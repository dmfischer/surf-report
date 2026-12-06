import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { StoredWriteup } from "../../model/writeup";
import { isStoredWriteup } from "../../util/writeup/writeup-shape";
import { writeupStorageFromEnv } from "../../util/writeup/writeup-storage";

// The latest write-up lives in one of two places (util/writeup/writeup-storage.ts chooses):
// - Locally: server/.cache/writeup.json (gitignored), so restarts (e.g. every save under `tsx watch`)
//   don't regenerate it. Resolved from this file, not the working directory.
// - On AWS (WRITEUP_BUCKET set): an S3 object, because a Lambda's disk is temporary and the scheduled
//   run and the API run in different Lambdas.
export const WRITEUP_FILE_PATH = path.join(__dirname, "..", "..", "..", ".cache", "writeup.json");

// The only part of S3Client we use. Typing the parameters below with it lets tests pass a fake
// object with a `send` method instead of a real client.
export type S3Sender = Pick<S3Client, "send">;

// One client for the whole process, created on first use so local dev (no bucket) never makes one.
// It finds its region and credentials itself (on Lambda, from the function's role).
let s3Client: S3Client | undefined;
function getS3Client(): S3Client {
    return (s3Client ??= new S3Client({}));
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

// Returns the saved write-up, or null if there isn't one or it can't be read (never throws).
// Reads on every call, on purpose: it's tiny, and it keeps GET /api/writeup independent of the
// scheduler's in-memory state (whatever the scheduler last saved is what gets served).
export async function loadWriteup(): Promise<StoredWriteup | null> {
    // Checked on every call (cheap) rather than once at module load, so tests can change process.env.
    const storage = writeupStorageFromEnv(process.env);
    if (storage.kind === "s3") {
        return loadWriteupFromS3(getS3Client(), storage.bucket, storage.key);
    }
    return loadWriteupFromFile();
}

async function loadWriteupFromFile(): Promise<StoredWriteup | null> {
    let text: string;
    try {
        text = await readFile(WRITEUP_FILE_PATH, "utf8");
    } catch (err) {
        // No file yet is normal (first start, or generation hasn't succeeded), so don't log it.
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        console.error(`Could not read ${WRITEUP_FILE_PATH}:`, err);
        return null;
    }
    return parseStoredWriteup(text, WRITEUP_FILE_PATH);
}

// Exported for tests, which pass a fake client.
export async function loadWriteupFromS3(s3: S3Sender, bucket: string, key: string): Promise<StoredWriteup | null> {
    const source = `s3://${bucket}/${key}`;
    let text: string;
    try {
        const response = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        // Body is a stream; transformToString reads all of it. It's only undefined for odd responses.
        if (!response.Body) {
            console.error(`${source} has no body`);
            return null;
        }
        text = await response.Body.transformToString("utf-8");
    } catch (err) {
        // No object yet is normal, like a missing file. The SDK names the error after S3's error code.
        // (S3 only says NoSuchKey if the role may list the bucket; otherwise it answers AccessDenied.)
        if ((err as Error).name === "NoSuchKey") return null;
        console.error(`Could not read ${source}:`, err);
        return null;
    }
    return parseStoredWriteup(text, source);
}

// Shared by both backends: JSON-parses and shape-checks what was read. `source` is only for logs.
function parseStoredWriteup(text: string, source: string): StoredWriteup | null {
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch (err) {
        console.error(`${source} is not valid JSON:`, err);
        return null;
    }

    if (!isStoredWriteup(parsed)) {
        console.error(`${source} doesn't have the expected StoredWriteup shape; ignoring it`);
        return null;
    }
    return parsed;
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

// Returns false on failure (logged, not thrown).
export async function saveWriteup(stored: StoredWriteup): Promise<boolean> {
    const storage = writeupStorageFromEnv(process.env);
    if (storage.kind === "s3") {
        return saveWriteupToS3(getS3Client(), storage.bucket, storage.key, stored);
    }
    return saveWriteupToFile(stored);
}

async function saveWriteupToFile(stored: StoredWriteup): Promise<boolean> {
    // Write to a temporary file next to the real one, then rename it into place. A rename on the same
    // disk swaps the file in one step, so a crash mid-write (or a reader at the same moment) never
    // sees half a JSON file; at worst a stray .tmp file is left behind.
    const tempPath = `${WRITEUP_FILE_PATH}.tmp`;
    try {
        // The .cache folder is gitignored, so it doesn't exist in a fresh checkout.
        await mkdir(path.dirname(WRITEUP_FILE_PATH), { recursive: true });
        await writeFile(tempPath, JSON.stringify(stored, null, 2), "utf8");
        await rename(tempPath, WRITEUP_FILE_PATH);
        return true;
    } catch (err) {
        console.error(`Failed to save write-up to ${WRITEUP_FILE_PATH}:`, err);
        return false;
    }
}

// Exported for tests. No temp-object trick needed: S3 replaces an object in one step, so readers
// see either the old write-up or the new one, never half of it.
export async function saveWriteupToS3(s3: S3Sender, bucket: string, key: string, stored: StoredWriteup): Promise<boolean> {
    try {
        await s3.send(new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: JSON.stringify(stored, null, 2),
            ContentType: "application/json",
        }));
        return true;
    } catch (err) {
        console.error(`Failed to save write-up to s3://${bucket}/${key}:`, err);
        return false;
    }
}
