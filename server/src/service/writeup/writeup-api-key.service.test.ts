import { describe, expect, it } from "vitest";
import { GetParameterCommand } from "@aws-sdk/client-ssm";
import { ensureAnthropicApiKey, SsmSender } from "./writeup-api-key.service";

// A fake SSM client: records each command and answers with `reply` (cast, like the S3 fake).
function fakeSsm(reply: () => unknown) {
    const sent: unknown[] = [];
    const ssm = {
        send: async (command: unknown) => {
            sent.push(command);
            return reply();
        },
    } as unknown as SsmSender;
    return { ssm, sent };
}

describe("ensureAnthropicApiKey", () => {
    it("does nothing when ANTHROPIC_API_KEY is already set", async () => {
        const env: Record<string, string | undefined> = { ANTHROPIC_API_KEY: "local-key", ANTHROPIC_API_KEY_PARAM: "/p" };
        const { ssm, sent } = fakeSsm(() => ({}));
        expect(await ensureAnthropicApiKey(env, ssm)).toBe(true);
        expect(sent).toHaveLength(0);
        expect(env.ANTHROPIC_API_KEY).toBe("local-key");
    });

    it("reads the key from SSM, decrypted, and puts it in env", async () => {
        const env: Record<string, string | undefined> = { ANTHROPIC_API_KEY_PARAM: "/surf-report/anthropic-key" };
        const { ssm, sent } = fakeSsm(() => ({ Parameter: { Value: "secret-key" } }));
        expect(await ensureAnthropicApiKey(env, ssm)).toBe(true);
        expect(env.ANTHROPIC_API_KEY).toBe("secret-key");
        const command = sent[0] as GetParameterCommand;
        expect(command).toBeInstanceOf(GetParameterCommand);
        expect(command.input).toEqual({ Name: "/surf-report/anthropic-key", WithDecryption: true });
    });

    it("returns false when neither variable is set", async () => {
        const { ssm, sent } = fakeSsm(() => ({}));
        expect(await ensureAnthropicApiKey({}, ssm)).toBe(false);
        expect(sent).toHaveLength(0);
    });

    it("returns false (never throws) when SSM fails", async () => {
        const env: Record<string, string | undefined> = { ANTHROPIC_API_KEY_PARAM: "/p" };
        const { ssm } = fakeSsm(() => { throw new Error("AccessDeniedException"); });
        expect(await ensureAnthropicApiKey(env, ssm)).toBe(false);
        expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    });

    it("returns false when the parameter has no value", async () => {
        const env: Record<string, string | undefined> = { ANTHROPIC_API_KEY_PARAM: "/p" };
        const { ssm } = fakeSsm(() => ({ Parameter: {} }));
        expect(await ensureAnthropicApiKey(env, ssm)).toBe(false);
        expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    });
});
