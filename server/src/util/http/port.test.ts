import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PORT, parsePort } from "./port";

describe("parsePort", () => {
    it("uses the default when PORT is unset or empty", () => {
        expect(parsePort(undefined)).toBe(DEFAULT_PORT);
        expect(parsePort("")).toBe(DEFAULT_PORT);
        expect(parsePort("  ")).toBe(DEFAULT_PORT);
    });

    it("parses a valid port", () => {
        expect(parsePort("8080")).toBe(8080);
        expect(parsePort("1")).toBe(1);
        expect(parsePort("65535")).toBe(65535);
    });

    it("falls back to the default for invalid values", () => {
        // Silence the warning so the test output stays clean.
        vi.spyOn(console, "warn").mockImplementation(() => {});
        for (const bad of ["abc", "30o1", "0", "-1", "65536", "80.5"]) {
            expect(parsePort(bad)).toBe(DEFAULT_PORT);
        }
        vi.restoreAllMocks();
    });
});
