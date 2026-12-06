import { readFile } from "node:fs/promises";
import path from "node:path";

// The directory holding stations.json and buoys.json, or undefined to fetch live (the default, e.g. `npm run dev`).
// Read on each call rather than once at import, so it always reflects the current environment.
export function getSnapshotDir(): string | undefined {
    return process.env.SNAPSHOT_DIR || undefined;
}

// Reads and JSON-parses <dir>/<fileName>. Returns the parsed value (still `unknown`: the caller checks
// its shape), or null if the file is missing or isn't valid JSON (logged, never thrown), so the
// caller can fall back to a live fetch.
export async function readSnapshotJson(dir: string, fileName: string): Promise<unknown | null> {
    const filePath = path.join(dir, fileName);
    try {
        return JSON.parse(await readFile(filePath, "utf8"));
    } catch (err) {
        console.error(`Could not read snapshot ${filePath}; falling back to a live fetch:`, err);
        return null;
    }
}
