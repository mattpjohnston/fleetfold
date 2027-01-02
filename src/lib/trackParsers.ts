import { parseCsvRows } from "./csv.ts";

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
const KNOTS_TO_MPS = 0.514444;

/**
 * Parses timestamps deterministically as UTC regardless of host TZ.
 * Accepts epoch seconds/ms, naive ISO/SQL strings (`YYYY-MM-DD HH:MM:SS` -> UTC),
 * trailing `Z`/`UTC`/`GMT`, and explicit numeric offsets (`±HH`, `±HHMM`, `±HH:MM`).
 * Never delegates to local-timezone `Date.parse`.
 */
export function parseUtcTimestampMs(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return Number.NaN;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const num = Number.parseFloat(trimmed);
    if (!Number.isFinite(num)) return Number.NaN;
    return num >= 1e11 ? Math.round(num) : Math.round(num * 1000);
  }
  const iso =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:\s*(?:Z|UTC|GMT|([+-])(\d{2})(?::?(\d{2}))?))?$/i.exec(
      trimmed,
    );
  if (!iso) return Number.NaN;
  const y = Number.parseInt(iso[1]!, 10);
  const mo = Number.parseInt(iso[2]!, 10);
  const d = Number.parseInt(iso[3]!, 10);
  const hh = Number.parseInt(iso[4]!, 10);
  const mm = Number.parseInt(iso[5]!, 10);
  const ss = iso[6] ? Number.parseInt(iso[6], 10) : 0;
  const ms = iso[7] ? Number.parseInt(iso[7].slice(0, 3).padEnd(3, "0"), 10) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || hh > 23 || mm > 59 || ss > 59) {
    return Number.NaN;
  }
  const baseUtc = Date.UTC(y, mo - 1, d, hh, mm, ss, ms);
  const check = new Date(baseUtc);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) {
    return Number.NaN;
  }
  if (!iso[8]) return baseUtc;
  const sign = iso[8] === "-" ? -1 : 1;
  const offH = Number.parseInt(iso[9]!, 10);
  const offM = iso[10] ? Number.parseInt(iso[10], 10) : 0;
  if (offH > 23 || offM > 59) return Number.NaN;
  return baseUtc - sign * (offH * 60 + offM) * 60_000;
}

function parseTagContent(block: string, tag: string): string | null {
  const rx = new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, "i");
  const m = rx.exec(block);
  return m ? m[1]!.trim() : null;
}

/**
 * Parses GPX XML `<trkpt>` entries without retaining biometric extensions (`hr`, `cad`, `power`).
 */
export function parseGpxTrack(xmlText: string, boatId: string): RawTrackPoint[] {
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
    const tsMs = parseUtcTimestampMs(timeRaw);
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
      cogDeg: Number.isFinite(courseVal) ? ((courseVal % 360) + 360) % 360 : null,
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
 * Clean-room Garmin/Apple Watch FIT binary parser. Only global message 20 (`record`) emits points.
 * A full timestamp (field 253) on any message anchors subsequent compressed-timestamp records.
 * Extracts timestamp (253), lat (0), lon (1), speed (6/73), and gps_accuracy (31).
 * Explicitly skips heart rate (3), cadence (4), power (7), calories, and all other biometric fields.
 */
export function parseFitTrack(buffer: ArrayBuffer, boatId: string): RawTrackPoint[] {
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
    const hasDevData = isDefinition && (recordHeader & 0x20) !== 0;
    const localMsgType = compressed ? (recordHeader >> 5) & 0x03 : recordHeader & 0x0f;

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
        // FIT compressed header encodes the low 5 bits of the timestamp (rolls over every 32 s).
        const offset = recordHeader & 0x1f;
        tsSec = lastTimestampSec + ((offset - (lastTimestampSec & 0x1f)) & 0x1f);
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
        // A full timestamp (field 253) on any message can anchor later compressed-timestamp records.
        if (fd.fieldNum === 253 && fd.size === 4) {
          const parsedTs = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          if (parsedTs !== null) tsSec = parsedTs;
        } else if (def.globalMsgNum === 20) {
          // Only read allowlisted positional/accuracy fields; skip HR(3), cadence(4), power(7), etc.
          if (fd.fieldNum === 0) {
            latRaw = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          } else if (fd.fieldNum === 1) {
            lonRaw = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          } else if (fd.fieldNum === 6) {
            speedMmps = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          } else if (fd.fieldNum === 73) {
            enhSpeedMmps = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          } else if (fd.fieldNum === 31) {
            gpsAccuracyM = readFitScalar(view, pos, fd.size, fd.baseType, def.littleEndian);
          }
        }
        pos += fd.size;
      }
      pos += def.devBytes;
      if (tsSec !== null) lastTimestampSec = tsSec;

      if (def.globalMsgNum === 20 && tsSec !== null && latRaw !== null && lonRaw !== null) {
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
 * Parses CSV track logs with allowlisted positional/timing columns only (biometrics excluded).
 * Supports single-boat CSVs or multi-boat CSVs containing a `boat_id`/`sail` column.
 */
export function parseCsvTrack(csvText: string, defaultBoatId: string): RawTrackPoint[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const idxOf = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const tsCol = idxOf(["timestamp", "time", "timestamp_utc", "utc", "iso_time", "timestamp_ms"]);
  const latCol = idxOf(["lat", "latitude"]);
  const lonCol = idxOf(["lon", "lng", "longitude"]);
  if (tsCol < 0 || latCol < 0 || lonCol < 0) return [];

  const boatCol = idxOf(["boat_id", "sail", "sailno", "sail_no"]);
  const sogMpsCol = idxOf(["sog_mps", "speed_mps", "sog", "speed"]);
  const sogKtCol = idxOf(["sog_kt", "sog_kts", "knots"]);
  const cogCol = idxOf(["cog", "cog_deg", "course", "heading"]);
  const accCol = idxOf(["accuracy", "accuracy_m", "hacc", "gps_accuracy"]);
  const hdopCol = idxOf(["hdop"]);

  const out: RawTrackPoint[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cols = rows[i]!;
    const tsMs = parseUtcTimestampMs(cols[tsCol] ?? "");
    const lat = Number.parseFloat(cols[latCol] ?? "");
    const lon = Number.parseFloat(cols[lonCol] ?? "");
    if (
      !Number.isFinite(tsMs) ||
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      Math.abs(lat) > 90 ||
      Math.abs(lon) > 180
    ) {
      continue;
    }
    const boatId = (boatCol >= 0 ? cols[boatCol] : "") || defaultBoatId;
    const rawMps = sogMpsCol >= 0 ? Number.parseFloat(cols[sogMpsCol] ?? "") : NaN;
    const rawKt = sogKtCol >= 0 ? Number.parseFloat(cols[sogKtCol] ?? "") : NaN;
    const sogMps =
      Number.isFinite(rawMps) && rawMps >= 0
        ? rawMps
        : Number.isFinite(rawKt) && rawKt >= 0
          ? rawKt * KNOTS_TO_MPS
          : null;
    const rawCog = cogCol >= 0 ? Number.parseFloat(cols[cogCol] ?? "") : NaN;
    const rawAcc = accCol >= 0 ? Number.parseFloat(cols[accCol] ?? "") : NaN;
    const rawHdop = hdopCol >= 0 ? Number.parseFloat(cols[hdopCol] ?? "") : NaN;
    out.push({
      boatId,
      timestampMs: tsMs,
      lat,
      lon,
      sogMps,
      cogDeg: Number.isFinite(rawCog) ? ((rawCog % 360) + 360) % 360 : null,
      reportedAccuracyM: Number.isFinite(rawAcc) && rawAcc >= 0 ? rawAcc : null,
      hdop: Number.isFinite(rawHdop) && rawHdop > 0 ? rawHdop : null,
    });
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
      pt.reportedAccuracyM !== null ? pt.reportedAccuracyM : pt.hdop !== null ? pt.hdop * 2.5 : 4.0;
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
