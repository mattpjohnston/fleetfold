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
    expect(analysis.finishStandings.length).toBeGreaterThanOrEqual(20);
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
  });
});
