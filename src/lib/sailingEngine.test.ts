import { describe, expect, it } from "vitest";
import { generateSyntheticFleet } from "../data/carrickfergusDemo";
import {
  correctedTimeS,
  estimateWindShifts,
  evaluateFleetRace,
  evaluateMarkRoomIncident,
  parseHandicapCsv,
  projectWgs84ToEnu,
} from "./sailingEngine";

describe("Sailing engine: ENU, handicaps, wind shifts, protest room, 60-boat fleet", () => {
  it("projects WGS84 to ENU and computes Portsmouth Yardstick and TCC handicap times", () => {
    const p = projectWgs84ToEnu(54.714, -5.805, 54.713, -5.805);
    expect(p.x).toBeCloseTo(0, 3);
    expect(p.z).toBeLessThan(-100);
    expect(correctedTimeS(1000, "py", 1000)).toBe(1000);
    expect(correctedTimeS(1000, "py", 1100)).toBeCloseTo(909.09, 2);
    expect(correctedTimeS(1000, "tcc", 0.95)).toBeCloseTo(950, 2);

    const parsed = parseHandicapCsv(
      "sail,name,class,scheme,rating,hull_length_m\nGBR 4512,Alpha,ILCA 7,py,1102,4.2\nIRL 1720,Bravo,BLYC 1,tcc,0.992,10.1\n",
    );
    expect(parsed).toHaveLength(2);
    expect(parsed[0]!.scheme).toBe("py");
    expect(parsed[1]!.scheme).toBe("tcc");
  });

  it("evaluates 24-boat Carrickfergus demo, flags indeterminate GPS overlap, and abstains on <3 tacks", () => {
    const fix24 = generateSyntheticFleet(24);
    const analysis = evaluateFleetRace(
      fix24.tracks,
      fix24.course,
      fix24.handicaps,
    );
    expect(analysis.finishStandingsByScheme.py.length).toBeGreaterThanOrEqual(
      10,
    );
    expect(analysis.finishStandingsByScheme.tcc.length).toBeGreaterThanOrEqual(
      10,
    );
    expect(
      analysis.finishStandingsByScheme.py.length +
        analysis.finishStandingsByScheme.tcc.length,
    ).toBeGreaterThanOrEqual(20);
    expect(analysis.windShifts.some((w) => w.status === "ok")).toBe(true);

    const verdict = evaluateMarkRoomIncident(analysis, fix24.course, {
      insideBoatId: "GBR 4512",
      outsideBoatId: "IRL 1720",
      markId: "W",
      timestampMs: fix24.incidentTimestampMs,
      hullLengthM: 4.2,
    });
    expect(verdict.rule41Notice).toContain("POST-RACE ADVISORY ONLY");
    expect(verdict.verdict).toBe("indeterminate_within_gps_error");

    // Fewer than 3 upwind boats per tack -> abstains honestly
    const sparse = estimateWindShifts(
      [0, 1000],
      {
        B1: [
          {
            boatId: "B1",
            x: 0,
            z: 0,
            headingDeg: 40,
            sogMps: 3,
            gpsErrorM: 4,
            isDropout: false,
            tack: "port",
          },
        ],
        B2: [
          {
            boatId: "B2",
            x: 0,
            z: 0,
            headingDeg: 320,
            sogMps: 3,
            gpsErrorM: 4,
            isDropout: false,
            tack: "starboard",
          },
        ],
      },
      0,
      0,
    );
    expect(sparse[0]!.status).toBe("insufficient_tacks");
    expect(sparse[0]!.inferredTwdDeg).toBeNull();
  });

  it("generates and evaluates 60-boat stress fleet cleanly", () => {
    const fix60 = generateSyntheticFleet(60);
    expect(fix60.tracks).toHaveLength(60);
    const analysis60 = evaluateFleetRace(
      fix60.tracks,
      fix60.course,
      fix60.handicaps,
    );
    expect(Object.keys(analysis60.boatSamplesById)).toHaveLength(60);
    // PY and TCC are ranked strictly separately (never mixed in one list)
    expect(
      analysis60.finishStandingsByScheme.py.every((r) => r.scheme === "py"),
    ).toBe(true);
    expect(
      analysis60.finishStandingsByScheme.tcc.every((r) => r.scheme === "tcc"),
    ).toBe(true);
  });

  it("halts retired boat scoring on missed mark, enforces mark-room GPS overlap/bounds, and uses L1 circular median", () => {
    const fix24 = generateSyntheticFleet(24);
    const first = fix24.tracks[0]!;
    // Truncate boat 0 right after the first half of the race so it misses later marks
    const truncated = {
      ...first,
      points: first.points.slice(0, Math.floor(first.points.length * 0.4)),
    };
    const retiredAnalysis = evaluateFleetRace(
      [truncated, ...fix24.tracks.slice(1)],
      fix24.course,
      fix24.handicaps,
      { raceStartMs: first.points[0]!.timestampMs + 60_000 },
    );
    expect(
      retiredAnalysis.finishStandingsByScheme.py.some(
        (r) => r.boatId === first.boatId,
      ),
    ).toBe(false);
    expect(
      retiredAnalysis.finishStandingsByScheme.tcc.some(
        (r) => r.boatId === first.boatId,
      ),
    ).toBe(false);
    expect(retiredAnalysis.raceStartMs).toBe(
      first.points[0]!.timestampMs + 60_000,
    );

    // Out-of-range timestamp returns indeterminate instead of clamping to an unrelated moment
    const oob = evaluateMarkRoomIncident(retiredAnalysis, fix24.course, {
      insideBoatId: "GBR 4512",
      outsideBoatId: "IRL 1720",
      markId: "W",
      timestampMs: retiredAnalysis.startMs - 10_000,
      hullLengthM: 4.2,
    });
    expect(oob.verdict).toBe("indeterminate_within_gps_error");

    // Synthetic overlapping GPS rings (sep <= combinedErr), clear_ahead, and outside_zone checks
    const mark = projectWgs84ToEnu(
      fix24.course.marks[0]!.lat,
      fix24.course.marks[0]!.lon,
      fix24.course.origin.lat,
      fix24.course.origin.lon,
    );
    const fakeAnalysis = {
      ...retiredAnalysis,
      startMs: 0,
      endMs: 2000,
      boatSamplesById: {
        A: [
          {
            boatId: "A",
            x: mark.x + 2,
            z: mark.z + 4,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.6,
            isDropout: false,
            tack: "port" as const,
          },
          {
            boatId: "A",
            x: mark.x + 10,
            z: mark.z - 22,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.5,
            isDropout: false,
            tack: "port" as const,
          },
          {
            boatId: "A",
            x: mark.x + 200,
            z: mark.z + 200,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.5,
            isDropout: false,
            tack: "port" as const,
          },
        ],
        B: [
          {
            boatId: "B",
            x: mark.x + 4,
            z: mark.z + 4,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.6,
            isDropout: false,
            tack: "port" as const,
          },
          {
            boatId: "B",
            x: mark.x + 10,
            z: mark.z + 4,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.5,
            isDropout: false,
            tack: "port" as const,
          },
          {
            boatId: "B",
            x: mark.x + 210,
            z: mark.z + 200,
            headingDeg: 0,
            sogMps: 3,
            gpsErrorM: 3.5,
            isDropout: false,
            tack: "port" as const,
          },
        ],
      },
    };
    expect(
      evaluateMarkRoomIncident(fakeAnalysis, fix24.course, {
        insideBoatId: "A",
        outsideBoatId: "B",
        markId: "W",
        timestampMs: 0,
        hullLengthM: 10.1,
      }).verdict,
    ).toBe("indeterminate_within_gps_error");
    expect(
      evaluateMarkRoomIncident(fakeAnalysis, fix24.course, {
        insideBoatId: "A",
        outsideBoatId: "B",
        markId: "W",
        timestampMs: 1000,
        hullLengthM: 6.0,
      }).verdict,
    ).toBe("clear_ahead");
    expect(
      evaluateMarkRoomIncident(fakeAnalysis, fix24.course, {
        insideBoatId: "A",
        outsideBoatId: "B",
        markId: "W",
        timestampMs: 2000,
        hullLengthM: 6.0,
      }).verdict,
    ).toBe("outside_zone");

    // True L1 circular median resists a single outlier heading inside a 60s window
    const times = Array.from({ length: 60 }, (_, i) => i * 1000);
    const makeTrack = (hdg: number, outlierAt0 = false) =>
      times.map((_, i) => ({
        boatId: "x",
        x: 0,
        z: 0,
        headingDeg: outlierAt0 && i < 10 ? 75 : hdg,
        sogMps: 3,
        gpsErrorM: 3.5,
        isDropout: false,
        tack: hdg < 180 ? ("port" as const) : ("starboard" as const),
      }));
    const wind = estimateWindShifts(
      times,
      {
        P1: makeTrack(42, true),
        P2: makeTrack(42),
        P3: makeTrack(42),
        S1: makeTrack(318),
        S2: makeTrack(318),
        S3: makeTrack(318),
      },
      0,
      0,
    );
    expect(wind[0]!.status).toBe("ok");
    expect(wind[0]!.inferredTwdDeg).toBeCloseTo(0, 0);
  });
});
