import express, { NextFunction, Request, Response } from "express";
import { getConditions } from "./service/spots/noaa-conditions.service";
import { loadStations } from "./service/noaa/noaa-stations.service";
import { loadBuoys } from "./service/ndbc/ndbc-buoys.service";
import { findSpotsNear, getSpot } from "./service/spots/spots.service";
import { getSpotConditions } from "./service/spots/spot-conditions.service";
import { loadWriteup } from "./service/writeup/writeup-store.service";
import { WriteupResponse } from "./model/writeup-response";
import { startWriteupScheduler } from "./service/writeup/writeup-scheduler.service";
import { parsePort } from "./util/http/port";

const app = express();
const PORT = parsePort(process.env.PORT);

// Cache-Control values, one per route. Browsers and CloudFront (in front of the Lambda) honour them,
// so repeat requests are answered from a cache instead of re-fetching NOAA/NWS/NDBC/Open-Meteo. That
// also keeps us well under Open-Meteo's free limit (~10,000 calls/day).
// Spots near a zip come from our own hand-curated list, so they only change when we deploy: a day.
const CACHE_SPOTS = "public, max-age=86400";
// Conditions: forecasts update about hourly and the buoy every 30-60 min, so 15 minutes is fresh
// enough to surf by while collapsing bursts of requests into one upstream fetch.
const CACHE_CONDITIONS = "public, max-age=900";
// The write-up is regenerated once a day, so an hour's delay in seeing a new one doesn't matter.
const CACHE_WRITEUP = "public, max-age=3600";
// Health checks and errors must always reach the server, so never store them anywhere. A cached
// 404 or 500 would keep being served after the problem is fixed.
const NO_STORE = "no-store";

// Middleware that sets the Cache-Control header for one route. Handlers that send an error replace
// it with NO_STORE (res.set overwrites an earlier value, as long as nothing has been sent yet).
function cacheControl(value: string) {
    return (req: Request, res: Response, next: NextFunction) => {
        res.set("Cache-Control", value);
        next();
    };
}

app.get("/status", cacheControl(NO_STORE), (req: Request, res: Response) => {
  res.json({ status: "ok" });
});

app.get("/health", cacheControl(NO_STORE), (req: Request, res: Response) => {
  res.json({ status: "ok" });
});

app.get("/api/conditions/:zipCode", cacheControl(CACHE_CONDITIONS), async (req: Request<{zipCode: string}>, res: Response) => {
    res.json(await getConditions(req.params.zipCode));
});

// GET /api/spots?zip=02882. The zip is a query parameter (not part of the path) because it filters
// the list of spots; /api/spots/:spotId will be one specific spot.
app.get("/api/spots", cacheControl(CACHE_SPOTS), (req: Request, res: Response) => {
    const zip = req.query.zip;
    // Query values can be a string, an array (?zip=1&zip=2) or missing, so check before using it.
    if (typeof zip !== "string" || zip === "") {
        res.set("Cache-Control", NO_STORE).status(400).json({ error: "Missing zip query parameter, e.g. /api/spots?zip=02882" });
        return;
    }
    res.json(findSpotsNear(zip));
});

// GET /api/spots/narragansett-town-beach/conditions
app.get("/api/spots/:spotId/conditions", cacheControl(CACHE_CONDITIONS), async (req: Request<{ spotId: string }>, res: Response) => {
    const spot = getSpot(req.params.spotId);
    // The spot is part of the URL path, so an unknown one is "not found" (404). That's unlike the zip
    // endpoints, where an unknown zip is a normal answer (200 with status "unknown_zip").
    if (!spot) {
        res.set("Cache-Control", NO_STORE).status(404).json({ error: `Unknown spot ${req.params.spotId}` });
        return;
    }
    res.json(await getSpotConditions(spot));
});

// GET /api/writeup: the latest AI-generated weekly outlook. A separate endpoint from /api/spots, so
// the spots lookup stays instant and doesn't depend on the write-up. It never calls the model: it
// only serves the copy the scheduler saved, so traffic here costs nothing extra.
app.get("/api/writeup", cacheControl(CACHE_WRITEUP), async (req: Request, res: Response) => {
    const stored = await loadWriteup();
    const response: WriteupResponse = stored
        ? { status: "ok", region: stored.region, generatedAt: stored.generatedAt, writeup: stored.writeup }
        : { status: "not_available", message: "The weekly outlook isn't available yet. Check back later." };
    res.json(response);
});

// No route matched: answer 404 ourselves. Express's built-in 404 page has no Cache-Control, so
// CloudFront could cache it for its default lifetime.
app.use((req: Request, res: Response) => {
  res.set("Cache-Control", NO_STORE).status(404).json({ error: "Not found" });
});

// Error-handling middleware (4 args) must be registered after the routes. Express 5 forwards
// rejected promises from async handlers here. Log the details, but don't leak them to the client.
app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
  console.error(`Unhandled error on ${req.method} ${req.originalUrl}:`, err);
  // The route's cacheControl middleware may already have set a public value, so replace it.
  res.set("Cache-Control", NO_STORE).status(500).json({ error: "Internal server error" });
});

async function start() {
  // Load startup data before listen(), so no request can arrive before it's ready.
  // Both downloads are independent, so run them at the same time. loadBuoys never throws.
  await Promise.all([loadStations(), loadBuoys()]);

  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    // On AWS Lambda (which always sets AWS_LAMBDA_FUNCTION_NAME) a separate scheduled Lambda
    // generates the write-up. Lambda freezes the process between requests, so an in-process timer
    // can't fire reliably there, and every running instance would start its own.
    if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
      console.log("Running on Lambda: in-process write-up scheduler skipped");
      return;
    }
    // Not awaited: generating the write-up takes a while and must never delay or break startup.
    // It doesn't throw, but the .catch is a safety net against an unhandled rejection.
    startWriteupScheduler().catch((err) => console.error("Write-up scheduler failed:", err));
  });
}

start().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
