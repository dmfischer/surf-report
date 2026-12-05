import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";

// On AWS the Anthropic key isn't a plain environment variable (anyone who can view the Lambda's
// settings could read it). It's an SSM Parameter Store "SecureString", encrypted with KMS, and the
// Lambda gets only the parameter's *name* in ANTHROPIC_API_KEY_PARAM. Locally, server/.env sets
// ANTHROPIC_API_KEY directly and none of this runs.

// The only part of SSMClient we use, so tests can pass a fake (see writeup-store.service.ts).
export type SsmSender = Pick<SSMClient, "send">;

// Makes sure process.env.ANTHROPIC_API_KEY is set, reading it from SSM if needed. Must run before
// the Anthropic client is created (writeup.service.ts creates it on first use).
// Returns false if there's no key (logged, not thrown), like the other services. `env` and `ssm` are
// parameters so tests can pass their own; by default the real ones (the SSM client is only created
// if it is actually needed).
export async function ensureAnthropicApiKey(
    env: Record<string, string | undefined> = process.env,
    ssm?: SsmSender,
): Promise<boolean> {
    // Already set (local .env, or a warm Lambda that read it on an earlier run): nothing to do.
    if (env.ANTHROPIC_API_KEY) {
        return true;
    }
    const parameterName = env.ANTHROPIC_API_KEY_PARAM;
    if (!parameterName) {
        console.error("Neither ANTHROPIC_API_KEY nor ANTHROPIC_API_KEY_PARAM is set");
        return false;
    }
    try {
        // WithDecryption: return the decrypted value, not the encrypted blob (needs kms:Decrypt).
        const command = new GetParameterCommand({ Name: parameterName, WithDecryption: true });
        const response = await (ssm ?? new SSMClient({})).send(command);
        const value = response.Parameter?.Value;
        if (!value) {
            console.error(`SSM parameter ${parameterName} is empty`);
            return false;
        }
        env.ANTHROPIC_API_KEY = value;
        return true;
    } catch (err) {
        // Never log the value itself; the error only names the parameter.
        console.error(`Could not read SSM parameter ${parameterName}:`, err);
        return false;
    }
}
