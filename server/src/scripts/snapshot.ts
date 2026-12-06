// `npm run snapshot` [-- <output dir>]
//
// Fetches the NOAA tide stations (with time zones computed) and the NDBC wave buoys live, and saves
// them as stations.json and buoys.json in server/snapshot/ (gitignored) or the given directory.
// Run at deploy time; the deployed server sets SNAPSHOT_DIR to that folder so loadStations() and
// loadBuoys() read these files instead of calling NOAA on every cold start.
//
// Exits non-zero if either list comes back empty, so a deploy never ships an empty snapshot.
// (loadBuoys() swallows errors, so this calls fetchBuoys(), which throws, instead.)
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fetchBuoys } from "../service/ndbc/ndbc-buoys.service";
import { fetchStations } from "../service/noaa/noaa-stations.service";
import {
    BUOYS_SNAPSHOT_FILE,
    BuoySnapshot,
    isBuoySnapshot,
    isStationSnapshot,
    STATIONS_SNAPSHOT_FILE,
    StationSnapshot,
} from "../util/snapshot/snapshot-shape";

const DEFAULT_OUTPUT_DIR = path.join(__dirname, "..", "..", "snapshot");

async function main(): Promise<void> {
    const outputDir = path.resolve(process.argv[2] ?? DEFAULT_OUTPUT_DIR);
    const generatedAt = new Date().toISOString();

    const [stations, buoys] = await Promise.all([fetchStations(), fetchBuoys()]);
    const stationSnapshot: StationSnapshot = { generatedAt, stations };
    const buoySnapshot: BuoySnapshot = { generatedAt, buoys };

    // The same checks the server runs when it reads the files (they also reject empty lists),
    // so anything written here is guaranteed to be accepted at startup.
    if (!isStationSnapshot(stationSnapshot)) {
        throw new Error(`Station snapshot is empty or malformed (${stations.length} stations); not writing it`);
    }
    if (!isBuoySnapshot(buoySnapshot)) {
        throw new Error(`Buoy snapshot is empty or malformed (${buoys.length} buoys); not writing it`);
    }

    await mkdir(outputDir, { recursive: true });
    await writeFile(path.join(outputDir, STATIONS_SNAPSHOT_FILE), JSON.stringify(stationSnapshot));
    await writeFile(path.join(outputDir, BUOYS_SNAPSHOT_FILE), JSON.stringify(buoySnapshot));
    console.log(`Wrote ${stations.length} stations and ${buoys.length} buoys to ${outputDir}`);
}

// No top-level await in CommonJS, so handle the promise here: any error sets a failing exit code.
main().catch((err) => {
    console.error("Snapshot failed:", err);
    process.exitCode = 1;
});
