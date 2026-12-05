import { describe, expect, it } from "vitest";
import { GetObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { StoredWriteup } from "../../model/writeup";
import { loadWriteupFromS3, S3Sender, saveWriteupToS3 } from "./writeup-store.service";

const STORED: StoredWriteup = {
    region: "south-county-ri",
    generatedAt: "2026-11-23T09:00:05.000Z",
    writeup: {
        headline: "Small but clean early in the week",
        days: [{ date: "2026-11-23", summary: "Knee-high and offshore at dawn.", bestBets: [] }],
        caveats: [],
    },
};

// A fake S3 client: records each command it's sent and answers with `reply`. The real send() has
// complicated overloaded types, so the fake is cast to S3Sender.
function fakeS3(reply: (command: unknown) => unknown) {
    const sent: unknown[] = [];
    const s3 = {
        send: async (command: unknown) => {
            sent.push(command);
            return reply(command);
        },
    } as unknown as S3Sender;
    return { s3, sent };
}

// What GetObject returns: Body is a stream with a transformToString() helper.
function objectWithBody(text: string) {
    return { Body: { transformToString: async () => text } };
}

// An error shaped like the SDK's: it sets `name` to S3's error code.
function s3Error(name: string): Error {
    const err = new Error(name);
    err.name = name;
    return err;
}

describe("loadWriteupFromS3", () => {
    it("reads and returns a valid stored write-up", async () => {
        const { s3, sent } = fakeS3(() => objectWithBody(JSON.stringify(STORED)));
        expect(await loadWriteupFromS3(s3, "bucket", "writeup.json")).toEqual(STORED);
        const command = sent[0] as GetObjectCommand;
        expect(command).toBeInstanceOf(GetObjectCommand);
        expect(command.input).toEqual({ Bucket: "bucket", Key: "writeup.json" });
    });

    it("returns null when the object doesn't exist yet", async () => {
        const { s3 } = fakeS3(() => { throw s3Error("NoSuchKey"); });
        expect(await loadWriteupFromS3(s3, "bucket", "writeup.json")).toBeNull();
    });

    it("returns null (never throws) on other S3 errors", async () => {
        const { s3 } = fakeS3(() => { throw s3Error("AccessDenied"); });
        expect(await loadWriteupFromS3(s3, "bucket", "writeup.json")).toBeNull();
    });

    it("returns null for invalid JSON", async () => {
        const { s3 } = fakeS3(() => objectWithBody("{ not json"));
        expect(await loadWriteupFromS3(s3, "bucket", "writeup.json")).toBeNull();
    });

    it("returns null when the JSON isn't a StoredWriteup", async () => {
        const { s3 } = fakeS3(() => objectWithBody(JSON.stringify({ hello: "world" })));
        expect(await loadWriteupFromS3(s3, "bucket", "writeup.json")).toBeNull();
    });
});

describe("saveWriteupToS3", () => {
    it("puts the write-up as JSON and returns true", async () => {
        const { s3, sent } = fakeS3(() => ({}));
        expect(await saveWriteupToS3(s3, "bucket", "prod/writeup.json", STORED)).toBe(true);
        const command = sent[0] as PutObjectCommand;
        expect(command).toBeInstanceOf(PutObjectCommand);
        expect(command.input.Bucket).toBe("bucket");
        expect(command.input.Key).toBe("prod/writeup.json");
        expect(command.input.ContentType).toBe("application/json");
        expect(JSON.parse(command.input.Body as string)).toEqual(STORED);
    });

    it("returns false (never throws) when S3 fails", async () => {
        const { s3 } = fakeS3(() => { throw s3Error("AccessDenied"); });
        expect(await saveWriteupToS3(s3, "bucket", "writeup.json", STORED)).toBe(false);
    });
});
