import { describe, expect, it } from "vitest";
import { writeupStorageFromEnv } from "./writeup-storage";

describe("writeupStorageFromEnv", () => {
    it("uses the local file when WRITEUP_BUCKET isn't set", () => {
        expect(writeupStorageFromEnv({})).toEqual({ kind: "file" });
    });

    it("treats an empty or blank WRITEUP_BUCKET as unset", () => {
        expect(writeupStorageFromEnv({ WRITEUP_BUCKET: "" })).toEqual({ kind: "file" });
        expect(writeupStorageFromEnv({ WRITEUP_BUCKET: "  " })).toEqual({ kind: "file" });
    });

    it("uses S3 with the default key when only WRITEUP_BUCKET is set", () => {
        expect(writeupStorageFromEnv({ WRITEUP_BUCKET: "surf-writeups" })).toEqual({
            kind: "s3",
            bucket: "surf-writeups",
            key: "writeup.json",
        });
    });

    it("uses WRITEUP_KEY when it's set", () => {
        expect(writeupStorageFromEnv({ WRITEUP_BUCKET: "surf-writeups", WRITEUP_KEY: "prod/writeup.json" })).toEqual({
            kind: "s3",
            bucket: "surf-writeups",
            key: "prod/writeup.json",
        });
    });
});
