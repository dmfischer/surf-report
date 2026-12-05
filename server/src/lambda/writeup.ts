import { loadBuoys } from "../service/ndbc/ndbc-buoys.service";
import { loadStations } from "../service/noaa/noaa-stations.service";
import { ensureAnthropicApiKey } from "../service/writeup/writeup-api-key.service";
import { runWriteup } from "../service/writeup/writeup-scheduler.service";

// AWS Lambda entry point for the scheduled write-up (an EventBridge schedule invokes it once a day).
// It replaces the in-process timer in writeup-scheduler.service.ts, which only makes sense for a
// server that keeps running; a Lambda runs only while it's handling an invocation.
//
// Unlike the rest of the server, this THROWS on failure: a thrown error marks the invocation as failed,
// which is what Lambda's Errors metric (and the alarm on it) counts. Returning normally means success.
// The event (the schedule's payload) isn't needed, so the handler takes no parameters.
export async function handler(): Promise<{ ok: true }> {
    // The key must be in process.env before writeup.service creates the Anthropic client. That
    // happens on first use (inside runWriteup), so doing it here, first, is early enough. On a warm
    // Lambda (one reused from an earlier invocation) the key is already set and this returns at once.
    if (!(await ensureAnthropicApiKey())) {
        throw new Error("No Anthropic API key; see the log above");
    }

    // Spot conditions need the tide stations and wave buoys, which the Express server loads at startup.
    // Loaded on every invocation rather than once per cold start: it runs once a day, so a warm reuse
    // is rare, and this keeps the lists fresh. loadStations throws on failure (fine: the run fails);
    // loadBuoys logs and carries on with no buoys.
    await Promise.all([loadStations(), loadBuoys()]);

    if (!(await runWriteup())) {
        throw new Error("Write-up run did not produce and save a write-up; see the log above");
    }
    return { ok: true };
}
