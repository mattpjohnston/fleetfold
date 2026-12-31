import { describe, expect, it } from "vitest";
import {
  clipAndSanitizeTrack,
  parseFitTrack,
  parseGpxTrack,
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
  [".", "F", "I", "T"].forEach((ch, idx) =>
    v.setUint8(8 + idx, ch.charCodeAt(0)),
  );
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
});
