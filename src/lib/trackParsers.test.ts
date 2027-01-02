import { describe, expect, it } from "vitest";
import {
  clipAndSanitizeTrack,
  parseCsvTrack,
  parseFitTrack,
  parseGpxTrack,
  parseUtcTimestampMs,
} from "./trackParsers";

function buildSyntheticFitBuffer(): ArrayBuffer {
  // 14-byte header + 1 definition (local 0, global 20, fields: ts(253), lat(0), lon(1), hr(3), acc(31)) + 1 data record
  const bodyBytes = 1 + 5 + 5 * 3 + 1 + 4 + 4 + 4 + 1 + 1;
  const buf = new ArrayBuffer(14 + bodyBytes);
  const v = new DataView(buf);
  v.setUint8(0, 14);
  v.setUint8(1, 0x20);
  v.setUint16(2, 2100, true);
  v.setUint32(4, bodyBytes, true);
  [".", "F", "I", "T"].forEach((ch, idx) => v.setUint8(8 + idx, ch.charCodeAt(0)));
  v.setUint16(12, 0, true);

  let p = 14;
  // Definition header (local 0)
  v.setUint8(p++, 0x40);
  v.setUint8(p++, 0);
  v.setUint8(p++, 0); // little-endian
  v.setUint16(p, 20, true);
  p += 2;
  v.setUint8(p++, 5); // 5 fields
  const fields: [number, number, number][] = [
    [253, 4, 0x86], // timestamp uint32
    [0, 4, 0x85], // lat sint32
    [1, 4, 0x85], // lon sint32
    [3, 1, 0x02], // heart_rate uint8 (must be stripped!)
    [31, 1, 0x02], // gps_accuracy uint8
  ];
  for (const [fNum, size, base] of fields) {
    v.setUint8(p++, fNum);
    v.setUint8(p++, size);
    v.setUint8(p++, base);
  }
  // Data record (local 0)
  v.setUint8(p++, 0x00);
  v.setUint32(p, 1_152_000_000, true);
  p += 4;
  const semiScale = 2 ** 31 / 180;
  v.setInt32(p, Math.round(54.71 * semiScale), true);
  p += 4;
  v.setInt32(p, Math.round(-5.8 * semiScale), true);
  p += 4;
  v.setUint8(p++, 162); // HR = 162 bpm (must be ignored)
  v.setUint8(p++, 4); // accuracy = 4m
  return buf;
}

function buildCompressedTimestampFitBuffer(reference: "record" | "event" | "none"): ArrayBuffer {
  // Local 0 includes full timestamp (253); local 3 omits field 253 and uses compressed header offset.
  const position = [0, 4, 0x85, 1, 4, 0x85];
  const timestamp = [253, 4, 0x86];
  const body = [0x40, 0, 0, 20, 0, 3, ...timestamp, ...position];
  body.push(0x43, 0, 0, 20, 0, 2, ...position);
  const coordinates = [0, 0, 0, 32, 0, 0, 0, 16]; // lat = 45°, lon = 22.5°
  if (reference === "record") body.push(0x00, 30, 0, 0, 64, ...coordinates);
  if (reference === "event") {
    body.push(0x41, 0, 0, 21, 0, 1, ...timestamp);
    body.push(0x01, 30, 0, 0, 64);
  }
  body.push(0xff, ...coordinates); // local 3, offset 31 (+1s)
  body.push(0xe1, ...coordinates); // local 3, offset 1 after 32s rollover (+3s)
  body.push(0xff, ...coordinates); // local 3, offset 31 after another rollover (+33s)
  body.push(0x00, 65, 0, 0, 64, ...coordinates); // normal full-timestamp record (+35s)

  const bytes = new Uint8Array(14 + body.length);
  bytes.set([14, 0x20, 0, 0, body.length, 0, 0, 0, 0x2e, 0x46, 0x49, 0x54]);
  bytes.set(body, 14);
  return bytes.buffer;
}

describe("GPX/FIT parsing and privacy clipping", () => {
  it("parses GPX points and ignores biometric extensions", () => {
    const gpx = `
      <gpx>
        <trk><trkseg>
          <trkpt lat="54.710" lon="-5.805">
            <time>2026-07-08T18:00:00Z</time>
            <hdop>2.0</hdop>
            <extensions><hr>158</hr><cad>80</cad></extensions>
          </trkpt>
          <trkpt lat="54.711" lon="-5.804">
            <time>2026-07-08T18:00:10Z</time>
          </trkpt>
        </trkseg></trk>
      </gpx>
    `;
    const raw = parseGpxTrack(gpx, "GBR 1");
    expect(raw).toHaveLength(2);
    expect(raw[0]!.hdop).toBe(2.0);
    expect("hr" in raw[0]!).toBe(false);
    const clean = clipAndSanitizeTrack(raw, {
      minLat: 54.7,
      maxLat: 54.72,
      minLon: -5.82,
      maxLon: -5.79,
      startMs: Date.parse("2026-07-08T18:00:00Z"),
      finishMs: Date.parse("2026-07-08T18:30:00Z"),
    });
    expect(clean.biometricsStripped).toBe(true);
    expect(clean.points[0]!.gpsErrorM).toBe(5.0);
    expect(clean.gapSegments).toHaveLength(1);
    expect(clean.gapSegments[0]!.durationMs).toBe(10_000);
  });

  it("parses binary FIT record message 20, strips heart rate, and floors GPS error at 3.5m", () => {
    const pts = parseFitTrack(buildSyntheticFitBuffer(), "IRL 1720");
    expect(pts).toHaveLength(1);
    expect(pts[0]!.lat).toBeCloseTo(54.71, 4);
    expect(pts[0]!.lon).toBeCloseTo(-5.8, 4);
    expect(pts[0]!.reportedAccuracyM).toBe(4);
    expect(Object.keys(pts[0]!)).not.toContain("heartRate");

    const clipped = clipAndSanitizeTrack(pts, {
      minLat: 54.7,
      maxLat: 54.72,
      minLon: -5.82,
      maxLon: -5.78,
      startMs: pts[0]!.timestampMs,
      finishMs: pts[0]!.timestampMs + 60_000,
    });
    expect(clipped.points).toHaveLength(1);
    expect(clipped.points[0]!.gpsErrorM).toBe(4);

    // Home driveway outside geofence must be clipped out
    const outside = clipAndSanitizeTrack(pts, {
      minLat: 55.0,
      maxLat: 55.1,
      minLon: -5.82,
      maxLon: -5.78,
      startMs: pts[0]!.timestampMs,
      finishMs: pts[0]!.timestampMs + 60_000,
    });
    expect(outside.points).toHaveLength(0);
    expect(outside.clippedCount).toBe(1);
  });

  it("decodes compressed FIT timestamps across 32s rollovers and keeps subsequent records (#5)", () => {
    const pts = parseFitTrack(buildCompressedTimestampFitBuffer("record"), "IRL 1720");
    expect(pts).toHaveLength(5);
    expect(pts.map((pt) => pt.timestampMs - pts[0]!.timestampMs)).toEqual([
      0, 1000, 3000, 33000, 35000,
    ]);
    expect(pts[1]!.lat).toBe(45);
    expect(pts[2]!.lon).toBe(22.5);
  });

  it("uses a FIT event timestamp to anchor compressed records without emitting the event (#5)", () => {
    const pts = parseFitTrack(buildCompressedTimestampFitBuffer("event"), "IRL 1720");
    expect(pts).toHaveLength(4);
    expect(pts[0]!.timestampMs).toBe(Date.UTC(1989, 11, 31) + 0x4000001f * 1000);
  });

  it("skips unanchored compressed FIT records without truncating subsequent normal records (#5)", () => {
    const pts = parseFitTrack(buildCompressedTimestampFitBuffer("none"), "IRL 1720");
    expect(pts).toHaveLength(1);
    expect(pts[0]!.timestampMs).toBe(Date.UTC(1989, 11, 31) + 0x40000041 * 1000);
  });

  it("parses CSV tracks with ISO/epoch timestamps, knots conversion, and strips biometric columns", () => {
    const csv = [
      '"boat_id","timestamp","lat","lon","sog_kt","accuracy_m","heart_rate","power"',
      '"GBR 10","2026-07-08T18:00:00Z","54.710","-5.805","6.0","4.2","168","220"',
      '"IRL 20","1783533605","54.711","-5.804","5.0","3.8","155","190"',
    ].join("\n");
    const pts = parseCsvTrack(csv, "DEFAULT");
    expect(pts).toHaveLength(2);
    expect(pts[0]!.boatId).toBe("GBR 10");
    expect(pts[0]!.sogMps).toBeCloseTo(6.0 * 0.514444, 3);
    expect(pts[0]!.reportedAccuracyM).toBe(4.2);
    expect(Object.keys(pts[0]!)).not.toContain("heart_rate");
    expect(Object.keys(pts[0]!)).not.toContain("power");
    expect(pts[1]!.boatId).toBe("IRL 20");
    expect(pts[1]!.timestampMs).toBe(1_783_533_605_000);
  });

  it("parses naive ISO/SQL CSV timestamps deterministically as UTC regardless of host TZ", () => {
    const expectedMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    expect(parseUtcTimestampMs("2026-07-08 18:00:00")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08T18:00:00")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08 18:00:00 UTC")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08T18:00:00+00")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08 18:00:00-00")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08T19:00:00+01")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08T19:00:00 +01:00")).toBe(expectedMs);
    expect(parseUtcTimestampMs("2026-07-08T19:00:00+01:00")).toBe(expectedMs);
    expect(Number.isNaN(parseUtcTimestampMs("2026-02-30 18:00:00"))).toBe(true);
    expect(Number.isNaN(parseUtcTimestampMs("07-08-2026"))).toBe(true);
    expect(Number.isNaN(parseUtcTimestampMs("Jul 8 2026 18:00:00"))).toBe(true);

    const csv = [
      "timestamp_utc,lat,lon",
      "2026-07-08 18:00:00,54.710,-5.805",
      "2026-07-08 18:00:05.250,54.711,-5.804",
    ].join("\n");
    const pts = parseCsvTrack(csv, "UTC_TEST");
    expect(pts).toHaveLength(2);
    expect(pts[0]!.timestampMs).toBe(expectedMs);
    expect(pts[1]!.timestampMs).toBe(Date.UTC(2026, 6, 8, 18, 0, 5, 250));
  });
});
