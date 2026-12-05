import { Buoy } from "../../model/buoy";
import { Station } from "../../model/station";

// A snapshot is the station and buoy lists fetched once (by `npm run snapshot`, at deploy time) and
// saved as JSON, so the server can start without calling NOAA/NDBC. See loadStations()/loadBuoys().
// File names inside the snapshot directory, shared by the script that writes them and the services that read them.
export const STATIONS_SNAPSHOT_FILE = "stations.json";
export const BUOYS_SNAPSHOT_FILE = "buoys.json";

// What each file holds: when it was fetched (for logging) plus the list itself.
export interface StationSnapshot {
    generatedAt: string;
    stations: Station[];
}

export interface BuoySnapshot {
    generatedAt: string;
    buoys: Buoy[];
}

// JSON.parse returns `any`, and a file on disk can be anything (an old format, a truncated copy).
// These type guards check the shape at runtime; where they return true, TypeScript trusts the type.
// An empty list is rejected too: a snapshot with nothing in it is never what we want to serve.
export function isStationSnapshot(value: unknown): value is StationSnapshot {
    return (
        isObject(value) &&
        isTimestamp(value.generatedAt) &&
        Array.isArray(value.stations) &&
        value.stations.length > 0 &&
        value.stations.every(isStation)
    );
}

export function isBuoySnapshot(value: unknown): value is BuoySnapshot {
    return (
        isObject(value) &&
        isTimestamp(value.generatedAt) &&
        Array.isArray(value.buoys) &&
        value.buoys.length > 0 &&
        value.buoys.every(isBuoy)
    );
}

function isStation(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        typeof value.state === "string" &&
        isCoordinate(value.lat) &&
        isCoordinate(value.lng) &&
        (value.type === "R" || value.type === "S") &&
        // The whole point of the snapshot is that the zone is already computed, so it must be there.
        typeof value.timeZone === "string" &&
        value.timeZone !== ""
    );
}

function isBuoy(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.id === "string" &&
        typeof value.name === "string" &&
        isCoordinate(value.lat) &&
        isCoordinate(value.lng)
    );
}

// Number.isFinite rules out NaN and Infinity (which JSON can't hold anyway, but strings like "41.5" fail too).
function isCoordinate(value: unknown): boolean {
    return typeof value === "number" && Number.isFinite(value);
}

function isTimestamp(value: unknown): boolean {
    return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

// Arrays are objects too, so exclude them; null is typeof "object", so exclude it as well.
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
