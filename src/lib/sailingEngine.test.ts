import { describe, expect, it } from "vitest";
import { generateSyntheticFleet } from "../data/carrickfergusDemo";
import {
  computeCourseWaterGeofence,
  correctedTimeS,
  estimateWindShifts,
  evaluateFleetRace,
  evaluateMarkRoomIncident,
  inferUploadClipWindow,
  parseGunUtcOverride,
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
    const analysis = evaluateFleetRace(fix24.tracks, fix24.course, fix24.handicaps);
    expect(analysis.finishStandingsByScheme.py.length).toBeGreaterThanOrEqual(10);
    expect(analysis.finishStandingsByScheme.tcc.length).toBeGreaterThanOrEqual(10);
    expect(
      analysis.finishStandingsByScheme.py.length + analysis.finishStandingsByScheme.tcc.length,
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
            headingValid: true,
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
            headingValid: true,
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
    const analysis60 = evaluateFleetRace(fix60.tracks, fix60.course, fix60.handicaps);
    expect(Object.keys(analysis60.boatSamplesById)).toHaveLength(60);
    // PY and TCC are ranked strictly separately (never mixed in one list)
    expect(analysis60.finishStandingsByScheme.py.every((r) => r.scheme === "py")).toBe(true);
    expect(analysis60.finishStandingsByScheme.tcc.every((r) => r.scheme === "tcc")).toBe(true);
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
    expect(retiredAnalysis.finishStandingsByScheme.py.some((r) => r.boatId === first.boatId)).toBe(
      false,
    );
    expect(retiredAnalysis.finishStandingsByScheme.tcc.some((r) => r.boatId === first.boatId)).toBe(
      false,
    );
    expect(retiredAnalysis.raceStartMs).toBe(first.points[0]!.timestampMs + 60_000);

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
            headingValid: true,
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
            headingValid: true,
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
            headingValid: true,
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
            headingValid: true,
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
            headingValid: true,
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
            headingValid: true,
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

    // Stationary/invalid heading outside returns indeterminate instead of judging false 0° north
    const stationaryAnalysis = {
      ...fakeAnalysis,
      boatSamplesById: {
        A: fakeAnalysis.boatSamplesById.A!,
        B: [
          { ...fakeAnalysis.boatSamplesById.B![0]!, headingValid: false },
          ...fakeAnalysis.boatSamplesById.B!.slice(1),
        ],
      },
    };
    expect(
      evaluateMarkRoomIncident(stationaryAnalysis, fix24.course, {
        insideBoatId: "A",
        outsideBoatId: "B",
        markId: "W",
        timestampMs: 0,
        hullLengthM: 10.1,
      }).verdict,
    ).toBe("indeterminate_within_gps_error");

    // Fractional clock skew interpolating valid t=0 (180°) with invalid t=1000 must stay indeterminate
    const skewAnalysis = {
      ...fakeAnalysis,
      boatSamplesById: {
        A: fakeAnalysis.boatSamplesById.A!,
        B: [
          {
            ...fakeAnalysis.boatSamplesById.B![0]!,
            headingDeg: 180,
            headingValid: true,
          },
          {
            ...fakeAnalysis.boatSamplesById.B![1]!,
            headingDeg: 0,
            headingValid: false,
          },
          fakeAnalysis.boatSamplesById.B![2]!,
        ],
      },
    };
    expect(
      evaluateMarkRoomIncident(skewAnalysis, fix24.course, {
        insideBoatId: "A",
        outsideBoatId: "B",
        markId: "W",
        timestampMs: 0,
        clockSkewMs: 500,
        hullLengthM: 10.1,
      }).verdict,
    ).toBe("indeterminate_within_gps_error");

    // True L1 circular median resists a single outlier heading inside a 60s window
    const times = Array.from({ length: 60 }, (_, i) => i * 1000);
    const makeTrack = (hdg: number, outlierAt0 = false) =>
      times.map((_, i) => ({
        boatId: "x",
        x: 0,
        z: 0,
        headingDeg: outlierAt0 && i < 10 ? 75 : hdg,
        headingValid: true,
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

    // Water-only geofence excludes Carrickfergus ashore fixes and handles 150k points without stack overflow
    const waterBox = computeCourseWaterGeofence(fix24.course);
    expect(waterBox.maxLat).toBeLessThan(54.716);
    const baseMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    const huge = Array.from({ length: 150_000 }, (_, i) => ({
      boatId: "HUGE",
      timestampMs: baseMs + i * 100,
      lat: i === 0 ? 54.725 : 54.71,
      lon: -5.804,
      sogMps: 2,
      cogDeg: 180,
      reportedAccuracyM: 3.5,
      hdop: null,
    }));
    const winHuge = inferUploadClipWindow([huge], fix24.course, waterBox);
    expect(winHuge).not.toBeNull();
    expect(winHuge!.startMs).toBeGreaterThan(baseMs);

    // Pre-start milling near start line followed by oriented crossing picks crossing time, not milling
    const startA = fix24.course.startLine[0];
    const startB = fix24.course.startLine[1];
    const midLat = (startA.lat + startB.lat) / 2;
    const midLon = (startA.lon + startB.lon) / 2;
    const millingTrack = {
      boatId: "MILL1",
      clippedCount: 0,
      biometricsStripped: true as const,
      gapSegments: [],
      points: [
        // Milling north (pre-start side) of start line at t = 0..120s
        {
          timestampMs: baseMs,
          lat: midLat + 0.0004,
          lon: midLon,
          sogMps: 1.5,
          cogDeg: 180,
          gpsErrorM: 3.5,
        },
        {
          timestampMs: baseMs + 60_000,
          lat: midLat + 0.0002,
          lon: midLon,
          sogMps: 1.5,
          cogDeg: 180,
          gpsErrorM: 3.5,
        },
        // Oriented crossing southward past line toward Mark 1 (south of start line in demo)
        {
          timestampMs: baseMs + 120_000,
          lat: midLat + 0.0004,
          lon: midLon,
          sogMps: 3.0,
          cogDeg: 180,
          gpsErrorM: 3.5,
        },
        {
          timestampMs: baseMs + 125_000,
          lat: midLat - 0.0004,
          lon: midLon,
          sogMps: 3.0,
          cogDeg: 180,
          gpsErrorM: 3.5,
        },
      ],
    };
    const millAnalysis = evaluateFleetRace([millingTrack], fix24.course, []);
    expect(millAnalysis.raceStartSource).toBe("crossing_estimate");
    expect(millAnalysis.raceStartMs).toBeGreaterThan(baseMs + 115_000);
    expect(millAnalysis.raceStartMs).toBeLessThan(baseMs + 130_000);

    // Unfinished track sailing past finish mark L (near start line) must NOT truncate finish at 266s
    const unfinishedTrack = [
      {
        boatId: "UNF1",
        timestampMs: baseMs + 150_000,
        lat: midLat,
        lon: midLon,
        sogMps: 1.5,
        cogDeg: 180,
        reportedAccuracyM: 3.5,
        hdop: null,
      },
      {
        boatId: "UNF1",
        timestampMs: baseMs + 266_000,
        lat: fix24.course.marks[2]!.lat,
        lon: fix24.course.marks[2]!.lon,
        sogMps: 1.5,
        cogDeg: 180,
        reportedAccuracyM: 3.5,
        hdop: null,
      },
      {
        boatId: "UNF1",
        timestampMs: baseMs + 898_000,
        lat: fix24.course.marks[0]!.lat,
        lon: fix24.course.marks[0]!.lon,
        sogMps: 2.0,
        cogDeg: 180,
        reportedAccuracyM: 3.5,
        hdop: null,
      },
      {
        boatId: "UNF1",
        timestampMs: baseMs + 1_397_000,
        lat: fix24.course.marks[1]!.lat,
        lon: fix24.course.marks[1]!.lon,
        sogMps: 2.0,
        cogDeg: 90,
        reportedAccuracyM: 3.5,
        hdop: null,
      },
    ];
    const unfWin = inferUploadClipWindow([unfinishedTrack], fix24.course, waterBox);
    expect(unfWin).not.toBeNull();
    expect(unfWin!.finishMs).toBeGreaterThanOrEqual(baseMs + 1_397_000);
  });

  it("parses RFC 4180 quoted handicap CSV with BOM, embedded commas, and escaped quotes (#9)", () => {
    const quotedCsv = [
      '\uFEFF"sail","boat","class","scheme","rating","hull_length_m"',
      '"GBR 4512","Alpha, ""Blue"" One","ILCA 7","py","1102","4.2"',
      '"IRL 1720","Bravo, Too","BLYC Class 1","tcc","0.992","10.1"',
    ].join("\r\n");
    const parsed = parseHandicapCsv(quotedCsv);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toMatchObject({
      boatId: "GBR 4512",
      boatName: 'Alpha, "Blue" One',
      fleetClass: "ILCA 7",
      scheme: "py",
      rating: 1102,
      hullLengthM: 4.2,
    });
    expect(parsed[1]).toMatchObject({
      boatId: "IRL 1720",
      boatName: "Bravo, Too",
      scheme: "tcc",
      rating: 0.992,
      hullLengthM: 10.1,
    });
  });

  it("filters stationary GPS jitter so moored fleets do not fabricate tacks or wind shifts (#6)", () => {
    const fix24 = generateSyntheticFleet(24);
    const baseMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    const degPerM = 180 / (Math.PI * 6_371_000);
    const cosLat = Math.cos((54.71 * Math.PI) / 180);

    const buildMooredFleet = (sogMps: number | null) =>
      Array.from({ length: 24 }, (_, boatIdx) => {
        const baseLat = 54.706 + (boatIdx % 6) * 0.0002;
        const baseLon = -5.805 + Math.floor(boatIdx / 6) * 0.0003;
        const points = Array.from({ length: 660 }, (_, sec) => {
          const angle = Math.sin((boatIdx + 1) * 91.7 + sec * 13.3) * Math.PI * 2;
          const radiusM = 4.5 * (0.5 + 0.5 * Math.abs(Math.cos(sec * 3.7 + boatIdx)));
          return {
            timestampMs: baseMs + sec * 1000,
            lat: baseLat + Math.cos(angle) * radiusM * degPerM,
            lon: baseLon + (Math.sin(angle) * radiusM * degPerM) / cosLat,
            sogMps,
            cogDeg: null,
            gpsErrorM: 4.2,
          };
        });
        return {
          boatId: `MOOR ${boatIdx + 1}`,
          points,
          clippedCount: 0,
          biometricsStripped: true as const,
          gapSegments: [],
        };
      });

    for (const sogMode of [0, null] as const) {
      const analysis = evaluateFleetRace(buildMooredFleet(sogMode), fix24.course, []);
      expect(analysis.windShifts.length).toBeGreaterThan(0);
      expect(
        analysis.windShifts.every(
          (w) => w.status === "insufficient_tacks" && w.inferredTwdDeg === null,
        ),
      ).toBe(true);
      const allSamples = Object.values(analysis.boatSamplesById).flat();
      expect(allSamples.every((s) => s.tack === "unknown")).toBe(true);
    }
  });

  it("sizes the 3-hull-length zone from the nearer boat and evaluates RRS 2025-2028 Rule 18.2(a)(2) first-to-zone (#7)", () => {
    const fix24 = generateSyntheticFleet(24);
    const analysis = evaluateFleetRace(fix24.tracks, fix24.course, fix24.handicaps);

    // Issue #7 exact repro: IRL 1812 (10.1m hull, far) as inside vs GBR 4512 (4.2m hull, nearer W) as outside.
    const mixedSize = evaluateMarkRoomIncident(analysis, fix24.course, {
      insideBoatId: "IRL 1812",
      outsideBoatId: "GBR 4512",
      markId: "W",
      timestampMs: fix24.incidentTimestampMs,
      hullLengthM: 10.1,
    });
    expect(mixedSize.zoneRadiusM).toBeCloseTo(12.6, 1);
    expect(mixedSize.verdict).toBe("indeterminate_within_gps_error");

    // RRS 18.2(a)(2): OUTSIDE (6m hull -> 18m zone) reaches Mark G first while INSIDE is 24m clear astern;
    // INSIDE then catches up into a late overlap after zone entry -> OUTSIDE still entitled to mark-room.
    const wingMark = fix24.course.marks.find((m) => m.id === "G")!;
    const degPerM = 180 / (Math.PI * 6_371_000);
    const baseMs = Date.UTC(2026, 6, 8, 18, 10, 0);
    const mkTrack = (
      boatId: string,
      southDistAtSec: (s: number) => number,
      eastOffsetM: number,
    ) => ({
      boatId,
      clippedCount: 0,
      biometricsStripped: true as const,
      gapSegments: [],
      points: Array.from({ length: 24 }, (_, s) => ({
        timestampMs: baseMs + s * 1000,
        // Approaching Mark G heading due North (0°) from south of the mark
        lat: wingMark.lat - southDistAtSec(s) * degPerM,
        lon: wingMark.lon + (eastOffsetM * degPerM) / Math.cos((wingMark.lat * Math.PI) / 180),
        sogMps: 3.0,
        cogDeg: 0,
        gpsErrorM: 3.5,
      })),
    });

    const lateBargerAnalysis = evaluateFleetRace(
      [
        // Outside starts 60m south, reaches 18m zone at s=14 (d=18m), slows near mark so at s=20 d=4m
        mkTrack("OUTSIDE", (s) => Math.max(4, 60 - s * 3), 10),
        // Inside starts 84m south (24m astern at s=14 -> d=42m outside zone), sprints to d=4m at s=20 (late overlap!)
        mkTrack("INSIDE", (s) => (s <= 14 ? 84 - s * 3 : Math.max(4, 42 - (s - 14) * 6.5)), 0),
      ],
      fix24.course,
      [
        {
          boatId: "OUTSIDE",
          boatName: "Outside",
          fleetClass: "FF",
          scheme: "py",
          rating: 1024,
          hullLengthM: 6.0,
        },
        {
          boatId: "INSIDE",
          boatName: "Inside",
          fleetClass: "FF",
          scheme: "py",
          rating: 1024,
          hullLengthM: 6.0,
        },
      ],
      { raceStartMs: baseMs },
    );

    const lateVerdict = evaluateMarkRoomIncident(lateBargerAnalysis, fix24.course, {
      insideBoatId: "INSIDE",
      outsideBoatId: "OUTSIDE",
      markId: "G",
      timestampMs: baseMs + 20_000,
      hullLengthM: 6.0,
    });
    expect(lateVerdict.markId).toBe("G");
    expect(lateVerdict.zoneRadiusM).toBeCloseTo(18.0, 1);
    expect(lateVerdict.verdict).toBe("clear_astern");
    expect(lateVerdict.firstToZoneBoatId).toBe("OUTSIDE");
    expect(lateVerdict.firstToZoneStatus).toBe("outside_first");
    expect(lateVerdict.rule18Basis).toBe("18.2(a)(2)");
    expect(lateVerdict.markRoomEntitledBoatId).toBe("OUTSIDE");

    // Swapping argument order preserves the same entitled boat and first-to-zone winner.
    const lateSwapped = evaluateMarkRoomIncident(lateBargerAnalysis, fix24.course, {
      insideBoatId: "OUTSIDE",
      outsideBoatId: "INSIDE",
      markId: "G",
      timestampMs: baseMs + 20_000,
      hullLengthM: 6.0,
    });
    expect(lateSwapped.verdict).toBe("clear_ahead");
    expect(lateSwapped.firstToZoneBoatId).toBe("OUTSIDE");
    expect(lateSwapped.rule18Basis).toBe("18.2(a)(2)");
    expect(lateSwapped.markRoomEntitledBoatId).toBe("OUTSIDE");

    const cruiser10m = (boatId: string) => ({
      boatId,
      boatName: boatId,
      fleetClass: "BLYC 1",
      scheme: "tcc" as const,
      rating: 1.0,
      hullLengthM: 10.0,
    });

    // Symmetric equidistant overlap (12m apart, both 22.8m from mark): neither boat is provably inside beyond GPS error.
    const equidistantOverlap = evaluateFleetRace(
      [
        mkTrack("A", (s) => Math.max(12, 60 - s * 3), -6),
        mkTrack("B", (s) => Math.max(12, 60 - s * 3), 6),
      ],
      fix24.course,
      [cruiser10m("A"), cruiser10m("B")],
      { raceStartMs: baseMs },
    );
    const eqAB = evaluateMarkRoomIncident(equidistantOverlap, fix24.course, {
      insideBoatId: "A",
      outsideBoatId: "B",
      markId: "G",
      timestampMs: baseMs + 13_000,
    });
    const eqBA = evaluateMarkRoomIncident(equidistantOverlap, fix24.course, {
      insideBoatId: "B",
      outsideBoatId: "A",
      markId: "G",
      timestampMs: baseMs + 13_000,
    });
    expect(eqAB.verdict).toBe("indeterminate_within_gps_error");
    expect(eqAB.markRoomEntitledBoatId).toBeNull();
    expect(eqBA.verdict).toBe("indeterminate_within_gps_error");
    expect(eqBA.markRoomEntitledBoatId).toBeNull();

    // RRS 18.2(a)(1): Two 10m boats overlapped where INSIDE is provably nearer (>8m > 7m combined GPS error).
    const overlapAnalysis = evaluateFleetRace(
      [
        mkTrack("INSIDE", (s) => Math.max(8, 60 - s * 3), 0),
        mkTrack("OUTSIDE", (s) => Math.max(8, 60 - s * 3), 24),
      ],
      fix24.course,
      [cruiser10m("INSIDE"), cruiser10m("OUTSIDE")],
      { raceStartMs: baseMs },
    );
    const overlapAB = evaluateMarkRoomIncident(overlapAnalysis, fix24.course, {
      insideBoatId: "INSIDE",
      outsideBoatId: "OUTSIDE",
      markId: "G",
      timestampMs: baseMs + 16_000,
    });
    const overlapBA = evaluateMarkRoomIncident(overlapAnalysis, fix24.course, {
      insideBoatId: "OUTSIDE",
      outsideBoatId: "INSIDE",
      markId: "G",
      timestampMs: baseMs + 16_000,
    });
    expect(overlapAB.zoneRadiusM).toBeCloseTo(30.0, 1);
    expect(overlapAB.verdict).toBe("overlap_established");
    expect(overlapAB.rule18Basis).toBe("18.2(a)(1)");
    expect(overlapAB.markRoomEntitledBoatId).toBe("INSIDE");
    expect(overlapBA.verdict).toBe("overlap_established");
    expect(overlapBA.rule18Basis).toBe("18.2(a)(1)");
    expect(overlapBA.markRoomEntitledBoatId).toBe("INSIDE");

    // RRS 18.1(a): Opposite tacks on a beat to windward at windward mark W -> Rule 18 does not apply.
    const markW = fix24.course.marks.find((m) => m.id === "W")!;
    const cosW = Math.cos((markW.lat * Math.PI) / 180);
    // In Carrickfergus demo, start-to-W bearing (approx TWD) is ~176° (south).
    // Port tack beats ~218° (SW, +42° right of TWD); starboard tack beats ~134° (SE, -42° left of TWD).
    const mkBeatTrack = (boatId: string, headingDeg: number, leadOffsetM: number) => {
      const rad = (headingDeg * Math.PI) / 180;
      const vx = Math.sin(rad); // east m/m
      const vn = Math.cos(rad); // north m/m
      return {
        boatId,
        clippedCount: 0,
        biometricsStripped: true as const,
        gapSegments: [],
        points: Array.from({ length: 24 }, (_, s) => {
          const distBack = Math.max(4, 60 + leadOffsetM - s * 3);
          const eastM = -vx * distBack;
          const northM = -vn * distBack;
          return {
            timestampMs: baseMs + s * 1000,
            lat: markW.lat + northM * degPerM,
            lon: markW.lon + (eastM * degPerM) / cosW,
            sogMps: 3.0,
            cogDeg: headingDeg,
            gpsErrorM: 3.5,
          };
        }),
      };
    };
    const oppTacksAnalysis = evaluateFleetRace(
      [mkBeatTrack("PORT_BOAT", 218, 0), mkBeatTrack("STBD_BOAT", 134, 15)],
      fix24.course,
      [cruiser10m("PORT_BOAT"), cruiser10m("STBD_BOAT")],
      { raceStartMs: baseMs },
    );
    const oppPS = evaluateMarkRoomIncident(oppTacksAnalysis, fix24.course, {
      insideBoatId: "PORT_BOAT",
      outsideBoatId: "STBD_BOAT",
      markId: "W",
      timestampMs: baseMs + 16_000,
    });
    const oppSP = evaluateMarkRoomIncident(oppTacksAnalysis, fix24.course, {
      insideBoatId: "STBD_BOAT",
      outsideBoatId: "PORT_BOAT",
      markId: "W",
      timestampMs: baseMs + 16_000,
    });
    // Converging opposite-tack approaches without verified true wind direction abstain honestly
    // (never guessing wind from start->M1 to emit a definite 18.1(a) or 18.2(a) ruling).
    expect(oppPS.verdict).toBe("indeterminate_within_gps_error");
    expect(oppPS.rule18Basis).toBe("none");
    expect(oppPS.markRoomEntitledBoatId).toBeNull();
    expect(oppPS.advisoryNote).toMatch(/18\.1\(a\)/);
    expect(oppSP.verdict).toBe("indeterminate_within_gps_error");
    expect(oppSP.rule18Basis).toBe("none");
    expect(oppSP.markRoomEntitledBoatId).toBeNull();
    expect(oppSP.advisoryNote).toMatch(/18\.1\(a\)/);

    const dinghy42m = (boatId: string) => ({
      boatId,
      boatName: boatId,
      fleetClass: "ILCA 7",
      scheme: "py" as const,
      rating: 1102,
      hullLengthM: 4.2,
    });
    const makeFirstLegCourse = (firstLegOffsetDeg: number) => {
      const startMidLat = (fix24.course.startLine[0].lat + fix24.course.startLine[1].lat) / 2;
      const startMidLon = (fix24.course.startLine[0].lon + fix24.course.startLine[1].lon) / 2;
      const cosStart = Math.cos((startMidLat * Math.PI) / 180);
      const m1BearingRad = ((180 + firstLegOffsetDeg) * Math.PI) / 180;
      return {
        ...fix24.course,
        marks: [
          {
            id: "R1",
            label: "Mark 1",
            lat: startMidLat + Math.cos(m1BearingRad) * 600 * degPerM,
            lon: startMidLon + (Math.sin(m1BearingRad) * 600 * degPerM) / cosStart,
            roundingSide: "port" as const,
          },
          ...fix24.course.marks,
        ],
        roundingSequence: ["R1", "W", "G", "L"],
      };
    };

    // Reaching first leg (30°, 45°, 60°, 90° off wind): opposite-tack approaches abstain honestly.
    for (const firstLegOffsetDeg of [30, 45, 60, 90] as const) {
      const reachCourse = makeFirstLegCourse(firstLegOffsetDeg);
      const reachAnalysis = evaluateFleetRace(
        [mkBeatTrack("PORT_BOAT", 210, 0), mkBeatTrack("STBD_BOAT", 150, 40)],
        reachCourse,
        [dinghy42m("PORT_BOAT"), dinghy42m("STBD_BOAT")],
        { raceStartMs: baseMs },
      );
      const rPS = evaluateMarkRoomIncident(reachAnalysis, reachCourse, {
        insideBoatId: "PORT_BOAT",
        outsideBoatId: "STBD_BOAT",
        markId: "W",
        timestampMs: baseMs + 19_000,
      });
      const rSP = evaluateMarkRoomIncident(reachAnalysis, reachCourse, {
        insideBoatId: "STBD_BOAT",
        outsideBoatId: "PORT_BOAT",
        markId: "W",
        timestampMs: baseMs + 19_000,
      });
      expect(rPS.verdict).toBe("indeterminate_within_gps_error");
      expect(rPS.rule18Basis).toBe("none");
      expect(rPS.markRoomEntitledBoatId).toBeNull();
      expect(rPS.advisoryNote).toMatch(/divergent headings|18\.1\(a\)/i);
      expect(rSP.verdict).toBe("indeterminate_within_gps_error");
      expect(rSP.rule18Basis).toBe("none");
      expect(rSP.markRoomEntitledBoatId).toBeNull();
      expect(rSP.advisoryNote).toMatch(/divergent headings|18\.1\(a\)/i);
    }

    // 60° reaching first leg, same port tack (43° and 78° off wind = 35° apart < 45°):
    // Rule 18 applies normally and first-to-zone boat is entitled (never misclassified as 18.1(a)).
    const reach60Course = makeFirstLegCourse(60);
    const sameTackReachAnalysis = evaluateFleetRace(
      [mkBeatTrack("PORT_A", 223, 0), mkBeatTrack("PORT_B", 258, 40)],
      reach60Course,
      [dinghy42m("PORT_A"), dinghy42m("PORT_B")],
      { raceStartMs: baseMs },
    );
    const stAB = evaluateMarkRoomIncident(sameTackReachAnalysis, reach60Course, {
      insideBoatId: "PORT_A",
      outsideBoatId: "PORT_B",
      markId: "W",
      timestampMs: baseMs + 19_000,
    });
    const stBA = evaluateMarkRoomIncident(sameTackReachAnalysis, reach60Course, {
      insideBoatId: "PORT_B",
      outsideBoatId: "PORT_A",
      markId: "W",
      timestampMs: baseMs + 19_000,
    });
    expect(stAB.verdict).toBe("clear_ahead");
    expect(stAB.rule18Basis).toBe("18.2(a)(2)");
    expect(stAB.markRoomEntitledBoatId).toBe("PORT_A");
    expect(stBA.verdict).toBe("clear_astern");
    expect(stBA.rule18Basis).toBe("18.2(a)(2)");
    expect(stBA.markRoomEntitledBoatId).toBe("PORT_A");

    // 180° downwind start, opposite gybes (150° off wind = 60° apart >= 45°):
    // Abstains honestly without verified wind direction (never falsely emits 18.1(a)).
    const downwindCourse = makeFirstLegCourse(180);
    const oppGybeAnalysis = evaluateFleetRace(
      [mkBeatTrack("GYBE_A", 330, 0), mkBeatTrack("GYBE_B", 30, 40)],
      downwindCourse,
      [dinghy42m("GYBE_A"), dinghy42m("GYBE_B")],
      { raceStartMs: baseMs },
    );
    const gybeRes = evaluateMarkRoomIncident(oppGybeAnalysis, downwindCourse, {
      insideBoatId: "GYBE_A",
      outsideBoatId: "GYBE_B",
      markId: "W",
      timestampMs: baseMs + 19_000,
    });
    expect(gybeRes.verdict).toBe("indeterminate_within_gps_error");
    expect(gybeRes.rule18Basis).toBe("none");
    expect(gybeRes.markRoomEntitledBoatId).toBeNull();
  });

  it("strictly validates Gun UTC override times without rollover (#10)", () => {
    const baseMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    expect(parseGunUtcOverride("", baseMs)).toEqual({ kind: "empty" });
    expect(parseGunUtcOverride("  ", baseMs)).toEqual({ kind: "empty" });
    expect(parseGunUtcOverride("18:05", baseMs)).toEqual({
      kind: "valid",
      ms: Date.UTC(2026, 6, 8, 18, 5, 0),
    });
    expect(parseGunUtcOverride("23:59:59", baseMs)).toEqual({
      kind: "valid",
      ms: Date.UTC(2026, 6, 8, 23, 59, 59),
    });
    for (const bad of ["18:60:00", "24:00:00", "99:99", "18:00:60", "abc"]) {
      expect(parseGunUtcOverride(bad, baseMs).kind).toBe("invalid");
    }
  });

  it("computes non-inverted water geofences for southern and wraparound custom shorelines", () => {
    const southShoreCourse = {
      name: "Southern Shore Harbour",
      origin: { lat: 54.485, lon: -5.62 },
      startLine: [
        { lat: 54.481, lon: -5.622 },
        { lat: 54.481, lon: -5.618 },
      ] as const,
      marks: [
        { id: "W", label: "North", lat: 54.49, lon: -5.62, roundingSide: "port" as const },
        { id: "L", label: "South", lat: 54.482, lon: -5.62, roundingSide: "port" as const },
      ],
      roundingSequence: ["W", "L"],
      shorelinePolygons: [
        [
          { lat: 54.47, lon: -5.64 },
          { lat: 54.47, lon: -5.6 },
          { lat: 54.46, lon: -5.6 },
          { lat: 54.46, lon: -5.64 },
        ],
      ],
      chartAttribution: "Custom · NOT FOR NAVIGATION",
    };
    const southBox = computeCourseWaterGeofence(southShoreCourse);
    expect(southBox.minLat).toBeLessThan(54.481);
    expect(southBox.maxLat).toBeGreaterThan(54.49);
    expect(southBox.minLat).toBeGreaterThan(54.47);

    const lakeCourse = {
      ...southShoreCourse,
      shorelinePolygons: [
        [
          { lat: 54.46, lon: -5.64 },
          { lat: 54.51, lon: -5.64 },
          { lat: 54.51, lon: -5.6 },
          { lat: 54.46, lon: -5.6 },
        ],
      ],
    };
    const lakeBox = computeCourseWaterGeofence(lakeCourse);
    expect(lakeBox.minLat).toBeLessThan(54.481);
    expect(lakeBox.maxLat).toBeGreaterThan(54.49);
  });
});
