export interface RawTrackPoint {
  boatId: string;
  timestampMs: number;
  lat: number;
  lon: number;
  sogMps: number | null;
  cogDeg: number | null;
  reportedAccuracyM: number | null;
  hdop: number | null;
}

export interface RaceGeofenceBounds {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  startMs: number;
  finishMs: number;
}

export interface SanitizedTrackPoint {
  timestampMs: number;
  lat: number;
  lon: number;
  sogMps: number | null;
  cogDeg: number | null;
  gpsErrorM: number;
}

export interface TrackGapSegment {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface SanitizedTrack {
  boatId: string;
  points: SanitizedTrackPoint[];
  clippedCount: number;
  biometricsStripped: true;
  gapSegments: TrackGapSegment[];
}

const FIT_EPOCH_MS = Date.UTC(1989, 11, 31, 0, 0, 0);
const SEMICIRCLE_TO_DEG = 180 / 2 ** 31;
const MIN_CONSUMER_GPS_ERROR_M = 3.5;
const MAX_CONTIGUOUS_GAP_MS = 5_000;
const WINDOW_PAD_MS = 600_000; // 10 minutes before start / after finish

function parseTagContent(block: string, tag: string): string | null {
  const rx = new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, "i");
  const m = rx.exec(block);
  return m ? m[1]!.trim() : null;
}

/**
 * Parses GPX XML `<trkpt>` entries without retaining biometric extensions (`hr`, `cad`, `power`).
 */
export function parseGpxTrack(
  xmlText: string,
  boatId: string,
): RawTrackPoint[] {
  const out: RawTrackPoint[] = [];
  const trkptRe = /<trkpt\b([^>]*)>([\s\S]*?)<\/trkpt>/gi;
  let match: RegExpExecArray | null;
  while ((match = trkptRe.exec(xmlText)) !== null) {
    const attrs = match[1]!;
    const body = match[2]!;
    const latMatch = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonMatch = /\blon=["']([^"']+)["']/i.exec(attrs);
    if (!latMatch || !lonMatch) continue;
    const lat = Number.parseFloat(latMatch[1]!);
    const lon = Number.parseFloat(lonMatch[1]!);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      continue;
    }
    const timeRaw = parseTagContent(body, "time");
    if (!timeRaw) continue;
    const tsMs = Date.parse(timeRaw);
    if (!Number.isFinite(tsMs)) continue;

    const hdopRaw = parseTagContent(body, "hdop");
    const accRaw =
      parseTagContent(body, "hAcc") ??
      parseTagContent(body, "accuracy") ??
      parseTagContent(body, "gps_accuracy");
    const speedRaw = parseTagContent(body, "speed");
    const courseRaw = parseTagContent(body, "course");
    const hdopVal = hdopRaw ? Number.parseFloat(hdopRaw) : NaN;
    const accVal = accRaw ? Number.parseFloat(accRaw) : NaN;
    const speedVal = speedRaw ? Number.parseFloat(speedRaw) : NaN;
    const courseVal = courseRaw ? Number.parseFloat(courseRaw) : NaN;

    out.push({
      boatId,
      timestampMs: tsMs,
      lat,
      lon,
      sogMps: Number.isFinite(speedVal) && speedVal >= 0 ? speedVal : null,
      cogDeg: Number.isFinite(courseVal)
        ? ((courseVal % 360) + 360) % 360
        : null,
      reportedAccuracyM: Number.isFinite(accVal) && accVal >= 0 ? accVal : null,
      hdop: Number.isFinite(hdopVal) && hdopVal > 0 ? hdopVal : null,
    });
  }
  out.sort((a, b) => a.timestampMs - b.timestampMs);
  return out;
}

interface FitFieldDef {
  fieldNum: number;
  size: number;
  baseType: number;
}

interface FitMsgDef {
  globalMsgNum: number;
  littleEndian: boolean;
  fields: FitFieldDef[];
  devBytes: number;
}

function readFitScalar(
  view: DataView,
  offset: number,
  size: number,
  baseType: number,
  littleEndian: boolean,
): number | null {
  const typeId = baseType & 0x1f;
  if (offset + size > view.byteLength) return null;
  if (size === 4 && (typeId === 5 || typeId === 10)) {
    const v = view.getInt32(offset, littleEndian);
    return v === 0x7fffffff ? null : v;
  }
  if (size === 4 && (typeId === 6 || typeId === 12)) {
    const v = view.getUint32(offset, littleEndian);
    return v === 0xffffffff ? null : v;
  }
  if (size === 2 && (typeId === 4 || typeId === 11)) {
    const v = view.getUint16(offset, littleEndian);
    return v === 0xffff ? null : v;
  }
  if (size === 1 && (typeId === 2 || typeId === 0 || typeId === 10)) {
    const v = view.getUint8(offset);
    return v === 0xff ? null : v;
  }
  return null;
}

/**
 * Clean-room Garmin/Apple Watch FIT binary parser. Only message 20 (`record`) emits points.
 * A timestamp on any message can serve as the reference for a compressed timestamp.
 * Extracts timestamp (253), lat (0), lon (1), speed (6/73), and gps_accuracy (31).
 * Explicitly skips heart rate (3), cadence (4), power (7), calories, and all other biometric fields.
 */
export function parseFitTrack(
  buffer: ArrayBuffer,
  boatId: string,
): RawTrackPoint[] {
  const view = new DataView(buffer);
  if (view.byteLength < 14) {
    throw new Error("FIT file too short (< 14 bytes).");
  }
  const headerSize = view.getUint8(0);
  if (headerSize < 12 || headerSize > view.byteLength) {
    throw new Error("Invalid FIT header size.");
  }
  const magic =
    String.fromCharCode(view.getUint8(8)) +
    String.fromCharCode(view.getUint8(9)) +
    String.fromCharCode(view.getUint8(10)) +
    String.fromCharCode(view.getUint8(11));
  if (magic !== ".FIT") {
    throw new Error("Missing '.FIT' signature in header.");
  }
  const dataSize = view.getUint32(4, true);
  const dataEnd = Math.min(view.byteLength, headerSize + dataSize);
  let pos = headerSize;

  const defs = new Map<number, FitMsgDef>();
  let lastTimestampSec: number | null = null;
  const out: RawTrackPoint[] = [];

  while (pos < dataEnd) {
    const recordHeader = view.getUint8(pos);
    pos += 1;
    const compressed = (recordHeader & 0x80) !== 0;
    const isDefinition = !compressed && (recordHeader & 0x40) !== 0;
    const hasDevData = (recordHeader & 0x20) !== 0;
    const localMsgType = compressed
      ? (recordHeader >> 5) & 3
      : recordHeader & 0x0f;

    if (isDefinition) {
      if (pos + 5 > dataEnd) break;
      pos += 1; // reserved
      const arch = view.getUint8(pos);
      const littleEndian = arch === 0;
      pos += 1;
      const globalMsgNum = view.getUint16(pos, littleEndian);
      pos += 2;
      const numFields = view.getUint8(pos);
      pos += 1;
      const fields: FitFieldDef[] = [];
      for (let f = 0; f < numFields && pos + 3 <= dataEnd; f += 1) {
        const fieldNum = view.getUint8(pos);
        const size = view.getUint8(pos + 1);
        const baseType = view.getUint8(pos + 2);
        pos += 3;
        fields.push({ fieldNum, size, baseType });
      }
      let devBytes = 0;
      if (hasDevData && pos < dataEnd) {
        const numDevFields = view.getUint8(pos);
        pos += 1;
        for (let d = 0; d < numDevFields && pos + 3 <= dataEnd; d += 1) {
          devBytes += view.getUint8(pos + 1);
          pos += 3;
        }
      }
      defs.set(localMsgType, { globalMsgNum, littleEndian, fields, devBytes });
    } else {
      const def = defs.get(localMsgType);
      if (!def) break;
      let tsSec: number | null = null;
      if (compressed && lastTimestampSec !== null) {
        // The low five bits of the timestamp wrap every 32 seconds.
        const offset = recordHeader & 0x1f;
        tsSec = lastTimestampSec + ((offset - lastTimestampSec) & 0x1f);
      }
      let latRaw: number | null = null;
      let lonRaw: number | null = null;
      let speedMmps: number | null = null;
      let enhSpeedMmps: number | null = null;
      let gpsAccuracyM: number | null = null;

      for (const fd of def.fields) {
        if (pos + fd.size > dataEnd) {
          pos = dataEnd;
          break;
        }
        // A full timestamp on any message can anchor later compressed records.
        if (fd.fieldNum === 253 && fd.size === 4) {
          tsSec = readFitScalar(
            view,
            pos,
            fd.size,
            fd.baseType,
            def.littleEndian,
          );
        } else if (def.globalMsgNum === 20) {
          // Only read allowlisted positional/accuracy fields; skip HR(3), cadence(4), power(7), etc.
          if (fd.fieldNum === 0) {
            latRaw = readFitScalar(
              view,
              pos,
              fd.size,
              fd.baseType,
              def.littleEndian,
            );
          } else if (fd.fieldNum === 1) {
            lonRaw = readFitScalar(
              view,
              pos,
              fd.size,
              fd.baseType,
              def.littleEndian,
            );
          } else if (fd.fieldNum === 6) {
            speedMmps = readFitScalar(
              view,
              pos,
              fd.size,
              fd.baseType,
              def.littleEndian,
            );
          } else if (fd.fieldNum === 73) {
            enhSpeedMmps = readFitScalar(
              view,
              pos,
              fd.size,
              fd.baseType,
              def.littleEndian,
            );
          } else if (fd.fieldNum === 31) {
            gpsAccuracyM = readFitScalar(
              view,
              pos,
              fd.size,
              fd.baseType,
              def.littleEndian,
            );
          }
        }
        pos += fd.size;
      }
      pos += def.devBytes;
      if (tsSec !== null) lastTimestampSec = tsSec;

      if (
        def.globalMsgNum === 20 &&
        tsSec !== null &&
        latRaw !== null &&
        lonRaw !== null
      ) {
        const lat = latRaw * SEMICIRCLE_TO_DEG;
        const lon = lonRaw * SEMICIRCLE_TO_DEG;
        if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
          const speedRaw = enhSpeedMmps ?? speedMmps;
          out.push({
            boatId,
            timestampMs: FIT_EPOCH_MS + tsSec * 1000,
            lat,
            lon,
            sogMps: speedRaw !== null ? speedRaw / 1000 : null,
            cogDeg: null,
            reportedAccuracyM: gpsAccuracyM !== null ? gpsAccuracyM : null,
            hdop: null,
          });
        }
      }
    }
  }
  out.sort((a, b) => a.timestampMs - b.timestampMs);
  return out;
}

/**
 * Geofence-clips and time-windows raw points, flags >5 s dropouts, and floors GPS error at 3.5 m.
 */
export function clipAndSanitizeTrack(
  points: readonly RawTrackPoint[],
  bounds: RaceGeofenceBounds,
  boatId?: string,
): SanitizedTrack {
  const id = boatId ?? points[0]?.boatId ?? "UNKNOWN";
  const minTs = bounds.startMs - WINDOW_PAD_MS;
  const maxTs = bounds.finishMs + WINDOW_PAD_MS;
  const kept: SanitizedTrackPoint[] = [];
  let clippedCount = 0;

  for (const pt of points) {
    const inBox =
      pt.lat >= bounds.minLat &&
      pt.lat <= bounds.maxLat &&
      pt.lon >= bounds.minLon &&
      pt.lon <= bounds.maxLon;
    const inTime = pt.timestampMs >= minTs && pt.timestampMs <= maxTs;
    if (!inBox || !inTime) {
      clippedCount += 1;
      continue;
    }
    const inferredErr =
      pt.reportedAccuracyM !== null
        ? pt.reportedAccuracyM
        : pt.hdop !== null
          ? pt.hdop * 2.5
          : 4.0;
    kept.push({
      timestampMs: pt.timestampMs,
      lat: pt.lat,
      lon: pt.lon,
      sogMps: pt.sogMps,
      cogDeg: pt.cogDeg,
      gpsErrorM: Math.max(MIN_CONSUMER_GPS_ERROR_M, inferredErr),
    });
  }

  kept.sort((a, b) => a.timestampMs - b.timestampMs);
  const gapSegments: TrackGapSegment[] = [];
  for (let i = 1; i < kept.length; i += 1) {
    const prev = kept[i - 1]!;
    const cur = kept[i]!;
    const dt = cur.timestampMs - prev.timestampMs;
    if (dt > MAX_CONTIGUOUS_GAP_MS) {
      gapSegments.push({
        startMs: prev.timestampMs,
        endMs: cur.timestampMs,
        durationMs: dt,
      });
    }
  }

  return {
    boatId: id,
    points: kept,
    clippedCount,
    biometricsStripped: true,
    gapSegments,
  };
}
