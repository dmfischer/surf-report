import { describe, expect, it } from "vitest";
import { isBuoySnapshot, isStationSnapshot } from "./snapshot-shape";

function validStations() {
    return {
        generatedAt: "2026-12-05T12:00:00.000Z",
        stations: [
            {
                id: "8454658",
                name: "Narragansett Pier",
                state: "RI",
                lat: 41.4217,
                lng: -71.4567,
                type: "R",
                timeZone: "America/New_York",
            },
        ],
    };
}

function validBuoys() {
    return {
        generatedAt: "2026-12-05T12:00:00.000Z",
        buoys: [{ id: "44097", name: "Block Island, RI", lat: 40.967, lng: -71.126 }],
    };
}

describe("isStationSnapshot", () => {
    it("accepts a valid snapshot", () => {
        expect(isStationSnapshot(validStations())).toBe(true);
    });

    it("rejects values that aren't snapshot objects", () => {
        expect(isStationSnapshot(null)).toBe(false);
        expect(isStationSnapshot([])).toBe(false);
        expect(isStationSnapshot(validStations().stations)).toBe(false); // a bare array, not the wrapper
    });

    it("rejects an empty station list", () => {
        expect(isStationSnapshot({ ...validStations(), stations: [] })).toBe(false);
    });

    it("rejects a missing or invalid generatedAt", () => {
        const { generatedAt: _omit, ...withoutTime } = validStations();
        expect(isStationSnapshot(withoutTime)).toBe(false);
        expect(isStationSnapshot({ ...validStations(), generatedAt: "yesterday" })).toBe(false);
    });

    it("rejects a station without a timeZone", () => {
        const snapshot = validStations();
        const { timeZone: _omit, ...station } = snapshot.stations[0]!;
        expect(isStationSnapshot({ ...snapshot, stations: [station] })).toBe(false);
        expect(isStationSnapshot({ ...snapshot, stations: [{ ...station, timeZone: "" }] })).toBe(false);
    });

    it("rejects a station with string coordinates or an unknown type", () => {
        const snapshot = validStations();
        const station = snapshot.stations[0]!;
        expect(isStationSnapshot({ ...snapshot, stations: [{ ...station, lat: "41.42" }] })).toBe(false);
        expect(isStationSnapshot({ ...snapshot, stations: [{ ...station, type: "X" }] })).toBe(false);
    });
});

describe("isBuoySnapshot", () => {
    it("accepts a valid snapshot", () => {
        expect(isBuoySnapshot(validBuoys())).toBe(true);
    });

    it("rejects an empty or missing buoy list", () => {
        expect(isBuoySnapshot({ ...validBuoys(), buoys: [] })).toBe(false);
        expect(isBuoySnapshot({ generatedAt: "2026-12-05T12:00:00.000Z" })).toBe(false);
    });

    it("rejects a buoy with a missing field", () => {
        const { name: _omit, ...buoy } = validBuoys().buoys[0]!;
        expect(isBuoySnapshot({ ...validBuoys(), buoys: [buoy] })).toBe(false);
    });

    it("doesn't accept a station snapshot as a buoy snapshot", () => {
        expect(isBuoySnapshot(validStations())).toBe(false);
    });
});
