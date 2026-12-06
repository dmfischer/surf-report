import { Buoy } from "../../model/buoy";
import { LatLng } from "../../model/lat-lng";
import { haversineDistanceMiles } from "../../util/geo/haversine";
import { parseActiveStations, parseSpecFileIds } from "../../util/ndbc/ndbc";
import { BUOYS_SNAPSHOT_FILE, isBuoySnapshot } from "../../util/snapshot/snapshot-shape";
import { getSnapshotDir, readSnapshotJson } from "../snapshot/snapshot-file.service";

const ACTIVE_STATIONS_URL = "https://www.ndbc.noaa.gov/activestations.xml";
// Directory listing of realtime files; a <id>.spec file means the station reports waves.
const REALTIME_LISTING_URL = "https://www.ndbc.noaa.gov/data/realtime2/";

const FETCH_TIMEOUT_MS = 10_000;

export const DEFAULT_MAX_BUOY_DISTANCE_MILES = 50;

// Module-level cache, like the tide stations: loaded once at startup.
let buoys: Buoy[] = [];

// Loads the wave-reporting buoys. Unlike loadStations, a failure here doesn't stop the server:
// buoys are optional, so it's logged and buoys stays empty (responses then have buoy: null).
// With SNAPSHOT_DIR set it reads the saved snapshot first, falling back to a live fetch like loadStations.
export async function loadBuoys(): Promise<void> {
    const snapshotDir = getSnapshotDir();
    if (snapshotDir) {
        const parsed = await readSnapshotJson(snapshotDir, BUOYS_SNAPSHOT_FILE);
        if (isBuoySnapshot(parsed)) {
            buoys = parsed.buoys;
            console.log(`Loaded ${buoys.length} NDBC wave buoys from snapshot (${parsed.generatedAt})`);
            return;
        }
        if (parsed !== null) {
            console.error(`Snapshot ${BUOYS_SNAPSHOT_FILE} doesn't have the expected shape; falling back to a live fetch`);
        }
    }

    try {
        buoys = await fetchBuoys();
        console.log(`Loaded ${buoys.length} NDBC wave buoys`);
    } catch (error) {
        console.log("Failed to load NDBC buoys; continuing without them:", error);
    }
}

// Fetches the wave-reporting buoys from NDBC. Throws on failure (loadBuoys catches it).
// Exported for src/scripts/snapshot.ts, which saves the result; the server calls loadBuoys() instead.
export async function fetchBuoys(): Promise<Buoy[]> {
    const [stationsXml, listingHtml] = await Promise.all([
        fetchText(ACTIVE_STATIONS_URL),
        fetchText(REALTIME_LISTING_URL),
    ]);

    // activestations.xml lists ~1,350 stations, but only ~250 measure waves.
    const specIds = parseSpecFileIds(listingHtml);
    return parseActiveStations(stationsXml).filter((buoy) => specIds.has(buoy.id.toUpperCase()));
}

export interface NearestBuoy {
    buoy: Buoy;
    distanceMiles: number;
}

// The nearest wave buoy within maxDistanceMiles, or null.
// Note: nearest isn't always best. In RI it picks Buzzards Bay (44085, sheltered) over Block Island
// (44097); see docs/research/buoy-swell-data.md §7. Revisit before using it for swell.
export function findBuoy(location: LatLng, maxDistanceMiles: number = DEFAULT_MAX_BUOY_DISTANCE_MILES): NearestBuoy | null {
    let nearest: NearestBuoy | null = null;

    for (const buoy of buoys) {
        const distanceMiles = haversineDistanceMiles(location.lat, location.lng, buoy.lat, buoy.lng);
        if (!nearest || distanceMiles < nearest.distanceMiles) {
            nearest = { buoy, distanceMiles };
        }
    }

    return nearest && nearest.distanceMiles <= maxDistanceMiles ? nearest : null;
}

// A loaded wave buoy by id (e.g. a spot's buoyId), or undefined if it isn't in the list
// (unknown id, not reporting waves, or buoys failed to load).
export function getBuoy(id: string): Buoy | undefined {
    return buoys.find((buoy) => buoy.id.toUpperCase() === id.toUpperCase());
}

async function fetchText(url: string): Promise<string> {
    const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
        throw new Error(`${url}: ${response.status} ${response.statusText}`);
    }
    return response.text();
}
