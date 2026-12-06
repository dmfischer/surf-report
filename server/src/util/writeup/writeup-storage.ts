// Where the saved write-up lives. Locally it's a file (server/.cache/writeup.json); on AWS Lambda the
// disk is temporary and not shared between runs, so it's an object in an S3 bucket instead.
// A "discriminated union": `kind` says which variant it is, and checking it tells TypeScript which
// other fields exist.
export type WriteupStorage =
    | { kind: "file" }
    | { kind: "s3"; bucket: string; key: string };

export const DEFAULT_WRITEUP_KEY = "writeup.json";

// Chooses the backend from environment variables (passed in, so tests don't touch process.env):
// WRITEUP_BUCKET set → S3, object WRITEUP_KEY (default writeup.json); unset or empty → the local file.
// (process.env fits the parameter type: every variable is a string or missing.)
export function writeupStorageFromEnv(env: Record<string, string | undefined>): WriteupStorage {
    const bucket = env.WRITEUP_BUCKET?.trim();
    if (!bucket) {
        return { kind: "file" };
    }
    const key = env.WRITEUP_KEY?.trim() || DEFAULT_WRITEUP_KEY;
    return { kind: "s3", bucket, key };
}
