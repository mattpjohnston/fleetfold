import type { RawTrackPoint, SanitizedTrack } from "./trackParsers";

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface EnuPoint {
  x: number;
  z: number;
}

export interface CourseMark {
  id: string;
  label: string;
  lat: number;
  lon: number;
  roundingSide: "port" | "starboard";
}

export interface SailingCourse {
  name: string;
  origin: GeoPoint;
  startLine: readonly [GeoPoint, GeoPoint];
  marks: readonly CourseMark[];
  roundingSequence: readonly string[];
  shorelinePolygons: readonly (readonly GeoPoint[])[];
  chartAttribution: string;
}

export interface HandicapEntry {
  boatId: string;
  boatName: string;
  fleetClass: string;
  scheme: "py" | "tcc";
  rating: number;
  hullLengthM: number;
}

export interface BoatSampleState {
  boatId: string;
  x: number;
  z: number;
  headingDeg: number;
  headingValid: boolean;
  sogMps: number;
  gpsErrorM: number;
  isDropout: boolean;
  tack: "port" | "starboard" | "downwind" | "unknown";
}

export interface MarkRoundingRecord {
  boatId: string;
  markId: string;
  sequenceIdx: number;
  roundingMs: number;
  elapsedS: number;
  correctedS: number;
  fixUncertaintyS: number;
  scheme: "py" | "tcc";
  fleetClass: string;
}

export interface StandingRow {
  boatId: string;
  boatName: string;
  fleetClass: string;
  scheme: "py" | "tcc";
  rating: number;
  elapsedS: number;
  correctedS: number;
  fixUncertaintyS: number;
  position: number;
}

export interface WindShiftWindow {
  timestampMs: number;
  elapsedS: number;
  inferredTwdDeg: number | null;
  shiftFromStartDeg: number | null;
  portCount: number;
  starboardCount: number;
  status: "ok" | "insufficient_tacks";
}

export interface MarkRoomVerdict {
  insideBoatId: string;
  outsideBoatId: string;
  markId: string;
  timestampMs: number;
  clockSkewMs: number;
  zoneRadiusM: number;
  nearerBoatId: string | null;
  nearerHullLengthM: number;
  firstToZoneBoatId: string | null;
  firstToZoneTimestampMs: number | null;
  firstToZoneStatus:
    | "inside_first"
    | "outside_first"
    | "indeterminate_within_gps_error"
    | "outside_zone"
    | "not_observed";
  rule18Basis: "18.2(a)(1)" | "18.2(a)(2)" | "none";
  markRoomEntitledBoatId: string | null;
  insideDistToMarkM: number;
  outsideDistToMarkM: number;
  separationM: number;
  combinedErrorM: number;
  verdict:
    | "overlap_established"
    | "clear_ahead"
    | "clear_astern"
    | "outside_zone"
    | "indeterminate_within_gps_error";
  advisoryNote: string | null;
  rule41Notice: "POST-RACE ADVISORY ONLY · NOT OFFICIAL RACE COMMITTEE EVIDENCE";
}

export type GunUtcOverrideResult =
  | { kind: "empty" }
  | { kind: "valid"; ms: number }
  | { kind: "invalid"; error: string };

export interface FleetRaceAnalysis {
  startMs: number;
  raceStartMs: number;
  raceStartSource: "explicit" | "crossing_estimate" | "first_fix_fallback";
  endMs: number;
  durationS: number;
  sampleTimesMs: number[];
  boatSamplesById: Record<string, BoatSampleState[]>;
  roundingsBySeq: MarkRoundingRecord[][];
  standingsBySeq: StandingRow[];
  standingsBySeqAll: StandingRow[][];
  standingsBySchemeBySeq: { py: StandingRow[][]; tcc: StandingRow[][] };
  finishStandings: StandingRow[];
  finishStandingsByScheme: { py: StandingRow[]; tcc: StandingRow[] };
  windShifts: WindShiftWindow[];
  boatMetaById: Record<string, HandicapEntry>;
}

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_INTERP_GAP_MS = 5_000;

export function projectWgs84ToEnu(
  lat: number,
  lon: number,
  originLat: number,
  originLon: number,
): EnuPoint {
  const cosLat = Math.cos(originLat * DEG_TO_RAD);
  const east = (lon - originLon) * DEG_TO_RAD * EARTH_RADIUS_M * cosLat;
  const north = (lat - originLat) * DEG_TO_RAD * EARTH_RADIUS_M;
  // In Three.js right-handed Y-up: +X is East, -Z is North (so +Z is South).
  return { x: east, z: -north };
}

export function correctedTimeS(elapsedS: number, scheme: "py" | "tcc", rating: number): number {
  if (scheme === "py") {
    return (elapsedS * 1000) / rating;
  }
  return elapsedS * rating;
}

/**
 * Parses RFC 4180 CSV text into trimmed rows, handling UTF-8 BOM, quoted fields,
 * embedded commas/newlines inside quotes, and doubled double-quote escapes (`""`).
 */
function parseCsvRows(csvText: string): string[][] {
  const input = csvText.startsWith("\uFEFF") ? csvText.slice(1) : csvText;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let fieldStarted = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (!fieldStarted && ch === '"') {
      inQuotes = true;
      fieldStarted = true;
      continue;
    }
    if (ch === ",") {
      row.push(field.trim());
      field = "";
      fieldStarted = false;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) {
        rows.push(row);
      }
      row = [];
      field = "";
      fieldStarted = false;
      continue;
    }
    if (!fieldStarted && (ch === " " || ch === "\t")) {
      continue;
    }
    field += ch;
    fieldStarted = true;
  }

  if (fieldStarted || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
    }
  }
  return rows;
}

/**
 * Strictly validates an optional UTC race gun time (`HH:MM` or `HH:MM:SS`, 00:00:00-23:59:59).
 * Never lets Date.UTC silently roll impossible values (such as 18:60:00) into another hour.
 */
export function parseGunUtcOverride(rawInput: string, baseDateMs: number): GunUtcOverrideResult {
  const raw = rawInput.trim();
  if (!raw) return { kind: "empty" };
  const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!m) {
    return {
      kind: "invalid",
      error: "Invalid UTC time: use HH:MM or HH:MM:SS (00:00:00–23:59:59).",
    };
  }
  const hh = Number.parseInt(m[1]!, 10);
  const mm = Number.parseInt(m[2]!, 10);
  const ss = m[3] ? Number.parseInt(m[3], 10) : 0;
  if (hh > 23 || mm > 59 || ss > 59) {
    return {
      kind: "invalid",
      error: `Invalid UTC time "${raw}": hours must be 00–23 and minutes/seconds 00–59.`,
    };
  }
  const d = new Date(baseDateMs);
  const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hh, mm, ss);
  if (!Number.isFinite(ms)) {
    return {
      kind: "invalid",
      error: "Invalid UTC race date context.",
    };
  }
  return { kind: "valid", ms };
}

/**
 * Parses club-uploaded handicap CSV or Sailwave CSV exports (RFC 4180 compliant).
 * Expected columns (flexible order): boat_id/sail, boat_name/helm/boat, class, scheme (py|tcc), rating, hull_length_m.
 */
export function parseHandicapCsv(csvText: string): HandicapEntry[] {
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) return [];
  const headers = rows[0]!.map((h) => h.trim().toLowerCase());
  const idxOf = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const idCol = idxOf(["boat_id", "sail", "sailno", "sail no", "sail_no"]);
  const nameCol = idxOf(["boat_name", "name", "boat", "helm"]);
  const classCol = idxOf(["class", "fleet", "division"]);
  const schemeCol = idxOf(["scheme", "handicap_type", "type"]);
  const ratingCol = idxOf(["rating", "py", "tcc", "handicap"]);
  const lenCol = idxOf(["hull_length_m", "length_m", "loa_m"]);
  if (idCol < 0 || ratingCol < 0) return [];

  const entries: HandicapEntry[] = [];
  for (let i = 1; i < rows.length; i += 1) {
    const cols = rows[i]!;
    const boatId = cols[idCol];
    const rating = Number.parseFloat(cols[ratingCol] ?? "");
    if (!boatId || !Number.isFinite(rating) || rating <= 0) continue;
    const rawScheme = (schemeCol >= 0 ? cols[schemeCol] : "")?.toLowerCase();
    const scheme: "py" | "tcc" =
      rawScheme === "tcc" || rawScheme === "irc" || rawScheme === "echo" || rating < 5
        ? "tcc"
        : "py";
    const lenRaw = lenCol >= 0 ? Number.parseFloat(cols[lenCol] ?? "") : NaN;
    entries.push({
      boatId,
      boatName: (nameCol >= 0 ? cols[nameCol] : "") || boatId,
      fleetClass:
        (classCol >= 0 ? cols[classCol] : "") || (scheme === "py" ? "Dinghy PY" : "Cruiser BLYC"),
      scheme,
      rating,
      hullLengthM: Number.isFinite(lenRaw) && lenRaw > 0 ? lenRaw : scheme === "py" ? 4.8 : 9.2,
    });
  }
  return entries;
}

function normDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function angleDiffDeg(a: number, b: number): number {
  let d = ((a - b + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

function circularMedianDeg(anglesDeg: readonly number[]): number {
  if (anglesDeg.length === 0) return 0;
  if (anglesDeg.length === 1) return normDeg(anglesDeg[0]!);
  // True L1 circular median minimizing sum of absolute shortest angular distances.
  let best = normDeg(anglesDeg[0]!);
  let bestLoss = Number.POSITIVE_INFINITY;
  for (const cand of anglesDeg) {
    let loss = 0;
    for (const a of anglesDeg) {
      loss += Math.abs(angleDiffDeg(a, cand));
    }
    if (loss < bestLoss) {
      bestLoss = loss;
      best = normDeg(cand);
    }
  }
  return best;
}

function classifyTack(
  headingDeg: number,
  approxTwdDeg: number,
  sogMps: number,
): BoatSampleState["tack"] {
  if (sogMps < 0.8) return "unknown";
  const rel = angleDiffDeg(headingDeg, approxTwdDeg);
  if (Math.abs(rel) <= 75) {
    // Heading right of TWD (positive rel) means wind over port bow -> port tack.
    return rel >= 0 ? "port" : "starboard";
  }
  return "downwind";
}

export function computeCourseWaterGeofence(course: SailingCourse): {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
} {
  const coursePts = [...course.startLine, ...course.marks];
  let minLat = Number.POSITIVE_INFINITY;
  let maxLat = Number.NEGATIVE_INFINITY;
  let minLon = Number.POSITIVE_INFINITY;
  let maxLon = Number.NEGATIVE_INFINITY;
  for (const p of coursePts) {
    if (p.lat < minLat) minLat = p.lat;
    if (p.lat > maxLat) maxLat = p.lat;
    if (p.lon < minLon) minLon = p.lon;
    if (p.lon > maxLon) maxLon = p.lon;
  }
  const latPad = 0.008;
  const lonPad = 0.012;
  // Cap northern edge strictly south of the modelled shoreline so ashore town fixes are dropped.
  let shoreMinLat = Number.POSITIVE_INFINITY;
  for (const poly of course.shorelinePolygons) {
    for (const p of poly) {
      if (p.lat < shoreMinLat) shoreMinLat = p.lat;
    }
  }
  const waterNorthCap = Number.isFinite(shoreMinLat) ? shoreMinLat - 0.0005 : maxLat + latPad;
  return {
    minLat: minLat - latPad,
    maxLat: Math.min(maxLat + latPad, waterNorthCap),
    minLon: minLon - lonPad,
    maxLon: maxLon + lonPad,
  };
}

function detectStartLineCrossingMs(
  pts: readonly { timestampMs: number; x: number; z: number }[],
  course: SailingCourse,
): number | null {
  if (pts.length < 2) return null;
  const a = projectWgs84ToEnu(
    course.startLine[0].lat,
    course.startLine[0].lon,
    course.origin.lat,
    course.origin.lon,
  );
  const b = projectWgs84ToEnu(
    course.startLine[1].lat,
    course.startLine[1].lon,
    course.origin.lat,
    course.origin.lon,
  );
  const midX = (a.x + b.x) * 0.5;
  const midZ = (a.z + b.z) * 0.5;
  const lx = b.x - a.x;
  const lz = b.z - a.z;
  const len = Math.hypot(lx, lz);
  if (len < 1) return null;
  const firstMark =
    course.marks.find((m) => m.id === course.roundingSequence[0]) ?? course.marks[0]!;
  const m1 = projectWgs84ToEnu(firstMark.lat, firstMark.lon, course.origin.lat, course.origin.lon);
  let nx = -lz / len;
  let nz = lx / len;
  if ((m1.x - midX) * nx + (m1.z - midZ) * nz < 0) {
    nx = -nx;
    nz = -nz;
  }

  let lastCrossingMs: number | null = null;
  for (let i = 1; i < pts.length; i += 1) {
    const p0 = pts[i - 1]!;
    const p1 = pts[i]!;
    if (Math.hypot(p1.x - m1.x, p1.z - m1.z) <= 150) {
      break;
    }
    if (p1.timestampMs - p0.timestampMs > 30_000) continue;
    const s0 = (p0.x - midX) * nx + (p0.z - midZ) * nz;
    const s1 = (p1.x - midX) * nx + (p1.z - midZ) * nz;
    if (s0 <= 0 && s1 > 0) {
      const alpha = -s0 / (s1 - s0);
      const ix = p0.x + (p1.x - p0.x) * alpha;
      const iz = p0.z + (p1.z - p0.z) * alpha;
      const tLine = ((ix - a.x) * lx + (iz - a.z) * lz) / (len * len);
      if (tLine >= -0.25 && tLine <= 1.25) {
        lastCrossingMs = Math.round(p0.timestampMs + (p1.timestampMs - p0.timestampMs) * alpha);
      }
    }
  }
  return lastCrossingMs;
}

const MAX_RACE_WINDOW_MS = 4 * 3_600_000;

export function inferUploadClipWindow(
  rawTracks: readonly (readonly RawTrackPoint[])[],
  course: SailingCourse,
  geofence: { minLat: number; maxLat: number; minLon: number; maxLon: number },
  explicitGunMs?: number,
): {
  startMs: number;
  finishMs: number;
  source: "explicit" | "crossing_estimate" | "first_fix_fallback";
} | null {
  // Pass 1: find in-box time bounds and oriented start-line crossings using plain loops (stack-safe).
  let minInBoxMs = Number.POSITIVE_INFINITY;
  let maxInBoxMs = Number.NEGATIVE_INFINITY;
  const crossings: number[] = [];
  const inBoxTracks: { timestampMs: number; x: number; z: number }[][] = [];

  for (const raw of rawTracks) {
    const inBoxEnu: { timestampMs: number; x: number; z: number }[] = [];
    for (const p of raw) {
      if (
        p.lat >= geofence.minLat &&
        p.lat <= geofence.maxLat &&
        p.lon >= geofence.minLon &&
        p.lon <= geofence.maxLon
      ) {
        if (p.timestampMs < minInBoxMs) minInBoxMs = p.timestampMs;
        if (p.timestampMs > maxInBoxMs) maxInBoxMs = p.timestampMs;
        const enu = projectWgs84ToEnu(p.lat, p.lon, course.origin.lat, course.origin.lon);
        inBoxEnu.push({ timestampMs: p.timestampMs, x: enu.x, z: enu.z });
      }
    }
    if (inBoxEnu.length >= 2) {
      const c = detectStartLineCrossingMs(inBoxEnu, course);
      if (c !== null) crossings.push(c);
    }
    if (inBoxEnu.length > 0) inBoxTracks.push(inBoxEnu);
  }

  if (!Number.isFinite(minInBoxMs)) return null;
  let startMs = minInBoxMs;
  let source: "explicit" | "crossing_estimate" | "first_fix_fallback" = "first_fix_fallback";
  if (explicitGunMs !== undefined) {
    startMs = explicitGunMs;
    source = "explicit";
  } else if (crossings.length > 0) {
    crossings.sort((a, b) => a - b);
    startMs = crossings[Math.floor(crossings.length / 2)]!;
    source = "crossing_estimate";
  }

  const maxAllowedFinish = startMs + MAX_RACE_WINDOW_MS;
  // Pass 2: accept a finish timestamp only after every mark in roundingSequence is rounded in order.
  const markEnuMap = new Map<string, EnuPoint>();
  for (const m of course.marks) {
    markEnuMap.set(m.id, projectWgs84ToEnu(m.lat, m.lon, course.origin.lat, course.origin.lon));
  }
  const finishCandidates: number[] = [];
  for (const pts of inBoxTracks) {
    let searchFrom = -1;
    for (let i = 0; i < pts.length; i += 1) {
      if (pts[i]!.timestampMs >= startMs) {
        searchFrom = i;
        break;
      }
    }
    if (searchFrom < 0) continue;
    let lastRoundingMs: number | null = null;
    let completedAll = course.roundingSequence.length > 0;
    for (let seqIdx = 0; seqIdx < course.roundingSequence.length; seqIdx += 1) {
      const markPos = markEnuMap.get(course.roundingSequence[seqIdx]!);
      if (!markPos) {
        completedAll = false;
        break;
      }
      let bestIdx = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = searchFrom; i < pts.length; i += 1) {
        const pt = pts[i]!;
        if (pt.timestampMs > maxAllowedFinish) break;
        const d = Math.hypot(pt.x - markPos.x, pt.z - markPos.z);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        } else if (bestIdx >= 0 && bestDist < 85 && d > bestDist + 35) {
          break;
        }
      }
      if (bestIdx < 0 || bestDist > 140) {
        completedAll = false;
        break;
      }
      lastRoundingMs = pts[bestIdx]!.timestampMs;
      searchFrom = Math.min(pts.length - 1, bestIdx + 10);
    }
    if (completedAll && lastRoundingMs !== null) {
      finishCandidates.push(lastRoundingMs);
    }
  }

  let finishMs = Math.min(maxInBoxMs, maxAllowedFinish);
  let bestFinish = Number.NEGATIVE_INFINITY;
  for (const fc of finishCandidates) {
    if (fc > startMs && fc <= maxAllowedFinish && fc > bestFinish) {
      bestFinish = fc;
    }
  }
  if (Number.isFinite(bestFinish)) {
    finishMs = bestFinish;
  }
  if (finishMs <= startMs) finishMs = startMs + 60_000;
  return { startMs, finishMs, source };
}

function sampleTrackAt(
  pts: readonly {
    timestampMs: number;
    x: number;
    z: number;
    sogMps: number | null;
    gpsErrorM: number;
  }[],
  tMs: number,
  approxTwdDeg: number,
  boatId: string,
): BoatSampleState {
  if (pts.length === 0) {
    return {
      boatId,
      x: 0,
      z: 0,
      headingDeg: 0,
      headingValid: false,
      sogMps: 0,
      gpsErrorM: 5,
      isDropout: true,
      tack: "unknown",
    };
  }
  if (tMs <= pts[0]!.timestampMs) {
    return {
      boatId,
      x: pts[0]!.x,
      z: pts[0]!.z,
      headingDeg: 0,
      headingValid: false,
      sogMps: pts[0]!.sogMps ?? 0,
      gpsErrorM: pts[0]!.gpsErrorM,
      isDropout: pts[0]!.timestampMs - tMs > MAX_INTERP_GAP_MS,
      tack: "unknown",
    };
  }
  const last = pts[pts.length - 1]!;
  if (tMs >= last.timestampMs) {
    return {
      boatId,
      x: last.x,
      z: last.z,
      headingDeg: 0,
      headingValid: false,
      sogMps: last.sogMps ?? 0,
      gpsErrorM: last.gpsErrorM,
      isDropout: tMs - last.timestampMs > MAX_INTERP_GAP_MS,
      tack: "unknown",
    };
  }
  // Binary search bracketing segment
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.timestampMs <= tMs) lo = mid;
    else hi = mid;
  }
  const a = pts[lo]!;
  const b = pts[hi]!;
  const dtMs = b.timestampMs - a.timestampMs;
  if (dtMs > MAX_INTERP_GAP_MS) {
    // Hold last known fix and mark dropout honestly instead of interpolating across gap.
    return {
      boatId,
      x: a.x,
      z: a.z,
      headingDeg: 0,
      headingValid: false,
      sogMps: 0,
      gpsErrorM: Math.max(a.gpsErrorM, b.gpsErrorM),
      isDropout: true,
      tack: "unknown",
    };
  }
  const f = dtMs > 0 ? (tMs - a.timestampMs) / dtMs : 0;
  const x = a.x + (b.x - a.x) * f;
  const z = a.z + (b.z - a.z) * f;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const distM = Math.hypot(dx, dz);
  const gpsErrorM = Math.max(a.gpsErrorM, b.gpsErrorM);

  const reportedSog =
    a.sogMps !== null && b.sogMps !== null
      ? a.sogMps + (b.sogMps - a.sogMps) * f
      : (a.sogMps ?? b.sogMps);

  // Respect Doppler SOG when available: moored/drifting boats (<0.8 m/s) have no reliable sailing tack.
  if (reportedSog !== null && reportedSog < 0.8) {
    return {
      boatId,
      x,
      z,
      headingDeg: 0,
      headingValid: false,
      sogMps: reportedSog,
      gpsErrorM,
      isDropout: false,
      tack: "unknown",
    };
  }

  // Build a contiguous ±5 s local window (never crossing >5 s gaps) to separate real sailing from GPS jitter.
  let wLo = lo;
  while (
    wLo > 0 &&
    pts[wLo]!.timestampMs - pts[wLo - 1]!.timestampMs <= MAX_INTERP_GAP_MS &&
    tMs - pts[wLo - 1]!.timestampMs <= 5_000
  ) {
    wLo -= 1;
  }
  let wHi = hi;
  while (
    wHi + 1 < pts.length &&
    pts[wHi + 1]!.timestampMs - pts[wHi]!.timestampMs <= MAX_INTERP_GAP_MS &&
    pts[wHi + 1]!.timestampMs - tMs <= 5_000
  ) {
    wHi += 1;
  }

  const winCount = wHi - wLo + 1;
  let winErrM = gpsErrorM;
  for (let i = wLo; i <= wHi; i += 1) {
    if (pts[i]!.gpsErrorM > winErrM) winErrM = pts[i]!.gpsErrorM;
  }

  let earlyX = pts[wLo]!.x;
  let earlyZ = pts[wLo]!.z;
  let earlyT = pts[wLo]!.timestampMs;
  let lateX = pts[wHi]!.x;
  let lateZ = pts[wHi]!.z;
  let lateT = pts[wHi]!.timestampMs;
  if (winCount >= 4) {
    const k = Math.max(2, Math.floor(winCount / 3));
    earlyX = 0;
    earlyZ = 0;
    earlyT = 0;
    lateX = 0;
    lateZ = 0;
    lateT = 0;
    for (let i = 0; i < k; i += 1) {
      const ep = pts[wLo + i]!;
      const lp = pts[wHi - i]!;
      earlyX += ep.x;
      earlyZ += ep.z;
      earlyT += ep.timestampMs;
      lateX += lp.x;
      lateZ += lp.z;
      lateT += lp.timestampMs;
    }
    earlyX /= k;
    earlyZ /= k;
    earlyT /= k;
    lateX /= k;
    lateZ /= k;
    lateT /= k;
  }

  const winDx = lateX - earlyX;
  const winDz = lateZ - earlyZ;
  const winDistM = Math.hypot(winDx, winDz);
  const winDtS = (lateT - earlyT) / 1000;
  const winDerivedSog = winDtS > 0 ? winDistM / winDtS : 0;

  let sog: number;
  let headingValid: boolean;
  let headingDeg = 0;

  if (reportedSog === null) {
    // Without Doppler speed, displacement must exceed combined endpoint GPS error (2 * gpsErrorM) and 0.8 m/s.
    const exceedsJitter = winDistM > 2 * winErrM && winDerivedSog >= 0.8;
    sog = exceedsJitter ? winDerivedSog : 0;
    headingValid = exceedsJitter;
    if (headingValid) {
      headingDeg = normDeg(Math.atan2(winDx, -winDz) * RAD_TO_DEG);
    }
  } else {
    sog = reportedSog;
    if (winDistM > winErrM) {
      headingValid = true;
      headingDeg = normDeg(Math.atan2(winDx, -winDz) * RAD_TO_DEG);
    } else if (distM > 0.05) {
      headingValid = true;
      headingDeg = normDeg(Math.atan2(dx, -dz) * RAD_TO_DEG);
    } else {
      headingValid = false;
    }
  }

  return {
    boatId,
    x,
    z,
    headingDeg,
    headingValid,
    sogMps: sog,
    gpsErrorM,
    isDropout: false,
    tack: headingValid ? classifyTack(headingDeg, approxTwdDeg, sog) : "unknown",
  };
}

export function estimateWindShifts(
  sampleTimesMs: readonly number[],
  boatSamplesById: Record<string, BoatSampleState[]>,
  approxTwdDeg: number,
  startMs: number,
): WindShiftWindow[] {
  const boatIds = Object.keys(boatSamplesById);
  const out: WindShiftWindow[] = [];
  let baselineTwd: number | null = null;
  for (let idx = 0; idx < sampleTimesMs.length; idx += 60) {
    const winEnd = Math.min(sampleTimesMs.length, idx + 60);
    const tMs = sampleTimesMs[idx]!;
    const portAngles: number[] = [];
    const stbdAngles: number[] = [];
    for (const id of boatIds) {
      const samples = boatSamplesById[id];
      if (!samples) continue;
      const boatPort: number[] = [];
      const boatStbd: number[] = [];
      for (let k = idx; k < winEnd; k += 1) {
        const s = samples[k];
        if (!s || s.isDropout || !s.headingValid || s.sogMps < 1.5) continue;
        const rel = angleDiffDeg(s.headingDeg, approxTwdDeg);
        if (Math.abs(rel) > 78) continue;
        if (rel >= 0) boatPort.push(s.headingDeg);
        else boatStbd.push(s.headingDeg);
      }
      if (boatPort.length > 0 && boatPort.length >= boatStbd.length) {
        portAngles.push(circularMedianDeg(boatPort));
      } else if (boatStbd.length > 0) {
        stbdAngles.push(circularMedianDeg(boatStbd));
      }
    }
    if (portAngles.length < 3 || stbdAngles.length < 3) {
      out.push({
        timestampMs: tMs,
        elapsedS: Math.round((tMs - startMs) / 1000),
        inferredTwdDeg: null,
        shiftFromStartDeg: null,
        portCount: portAngles.length,
        starboardCount: stbdAngles.length,
        status: "insufficient_tacks",
      });
      continue;
    }
    const portMed = circularMedianDeg(portAngles);
    const stbdMed = circularMedianDeg(stbdAngles);
    // Bisector of two tack medians is the circular midpoint, not a 2-point L1 tie.
    const inferred = normDeg(portMed + angleDiffDeg(stbdMed, portMed) / 2);
    if (baselineTwd === null) baselineTwd = inferred;
    out.push({
      timestampMs: tMs,
      elapsedS: Math.round((tMs - startMs) / 1000),
      inferredTwdDeg: Math.round(inferred * 10) / 10,
      shiftFromStartDeg: Math.round(angleDiffDeg(inferred, baselineTwd) * 10) / 10,
      portCount: portAngles.length,
      starboardCount: stbdAngles.length,
      status: "ok",
    });
  }
  return out;
}

function approxCourseTwdDeg(course: SailingCourse): number {
  const sMidLat = (course.startLine[0].lat + course.startLine[1].lat) / 2;
  const sMidLon = (course.startLine[0].lon + course.startLine[1].lon) / 2;
  const sMid = projectWgs84ToEnu(sMidLat, sMidLon, course.origin.lat, course.origin.lon);
  const firstMark =
    course.marks.find((m) => m.id === course.roundingSequence[0]) ?? course.marks[0]!;
  const m1Enu = projectWgs84ToEnu(
    firstMark.lat,
    firstMark.lon,
    course.origin.lat,
    course.origin.lon,
  );
  return normDeg(Math.atan2(m1Enu.x - sMid.x, -(m1Enu.z - sMid.z)) * RAD_TO_DEG);
}

function hasDivergentApproachHeadings(a: BoatSampleState, b: BoatSampleState): boolean {
  if (!a.headingValid || !b.headingValid) return false;
  // Headings diverging by >= 45° cannot confirm same-tack approach without verified true wind direction.
  return Math.abs(angleDiffDeg(a.headingDeg, b.headingDeg)) >= 45;
}

export function evaluateFleetRace(
  tracks: readonly SanitizedTrack[],
  course: SailingCourse,
  handicaps: readonly HandicapEntry[],
  opts?: { raceStartMs?: number },
): FleetRaceAnalysis {
  const boatMetaById: Record<string, HandicapEntry> = {};
  for (const h of handicaps) boatMetaById[h.boatId] = h;
  for (const tr of tracks) {
    if (!boatMetaById[tr.boatId]) {
      boatMetaById[tr.boatId] = {
        boatId: tr.boatId,
        boatName: tr.boatId,
        fleetClass: "Open",
        scheme: "py",
        rating: 1000,
        hullLengthM: 5.0,
      };
    }
  }

  let startMs = Number.POSITIVE_INFINITY;
  let endMs = 0;
  const projectedByBoat: Record<
    string,
    {
      timestampMs: number;
      x: number;
      z: number;
      sogMps: number | null;
      gpsErrorM: number;
    }[]
  > = {};
  for (const tr of tracks) {
    if (tr.points.length === 0) continue;
    startMs = Math.min(startMs, tr.points[0]!.timestampMs);
    endMs = Math.max(endMs, tr.points[tr.points.length - 1]!.timestampMs);
    projectedByBoat[tr.boatId] = tr.points.map((p) => {
      const enu = projectWgs84ToEnu(p.lat, p.lon, course.origin.lat, course.origin.lon);
      return {
        timestampMs: p.timestampMs,
        x: enu.x,
        z: enu.z,
        sogMps: p.sogMps,
        gpsErrorM: p.gpsErrorM,
      };
    });
  }
  if (!Number.isFinite(startMs) || endMs <= startMs) {
    return {
      startMs: 0,
      raceStartMs: 0,
      raceStartSource: "first_fix_fallback",
      endMs: 0,
      durationS: 0,
      sampleTimesMs: [],
      boatSamplesById: {},
      roundingsBySeq: course.roundingSequence.map(() => []),
      standingsBySeq: [],
      standingsBySeqAll: course.roundingSequence.map(() => []),
      standingsBySchemeBySeq: {
        py: course.roundingSequence.map(() => []),
        tcc: course.roundingSequence.map(() => []),
      },
      finishStandings: [],
      finishStandingsByScheme: { py: [], tcc: [] },
      windShifts: [],
      boatMetaById,
    };
  }

  // Approximate true wind direction from start-line midpoint to first mark
  const approxTwdDeg = approxCourseTwdDeg(course);

  // Derive race start gun from explicit option or median oriented crossing of the start line toward Mark 1.
  let raceStartMs = opts?.raceStartMs ?? startMs;
  let raceStartSource: FleetRaceAnalysis["raceStartSource"] =
    opts?.raceStartMs !== undefined ? "explicit" : "first_fix_fallback";
  if (opts?.raceStartMs === undefined) {
    const startCrossings: number[] = [];
    for (const tr of tracks) {
      const pts = projectedByBoat[tr.boatId] ?? [];
      const crossing = detectStartLineCrossingMs(pts, course);
      if (crossing !== null) startCrossings.push(crossing);
    }
    if (startCrossings.length > 0) {
      startCrossings.sort((a, b) => a - b);
      raceStartMs = startCrossings[Math.floor(startCrossings.length / 2)]!;
      raceStartSource = "crossing_estimate";
    }
  }

  const durationS = Math.ceil((endMs - startMs) / 1000);
  const sampleTimesMs: number[] = [];
  for (let s = 0; s <= durationS; s += 1) {
    sampleTimesMs.push(startMs + s * 1000);
  }

  const boatSamplesById: Record<string, BoatSampleState[]> = {};
  for (const tr of tracks) {
    const pts = projectedByBoat[tr.boatId] ?? [];
    boatSamplesById[tr.boatId] = sampleTimesMs.map((t) =>
      sampleTrackAt(pts, t, approxTwdDeg, tr.boatId),
    );
  }

  // Sequential closest-approach mark rounding detection
  const markEnuMap = new Map<string, EnuPoint>();
  for (const m of course.marks) {
    markEnuMap.set(m.id, projectWgs84ToEnu(m.lat, m.lon, course.origin.lat, course.origin.lon));
  }
  const roundingsBySeq: MarkRoundingRecord[][] = course.roundingSequence.map(() => []);
  for (const tr of tracks) {
    const meta = boatMetaById[tr.boatId]!;
    const pts = projectedByBoat[tr.boatId] ?? [];
    let searchFrom = pts.findIndex((p) => p.timestampMs >= raceStartMs);
    if (searchFrom < 0) continue;
    for (let seqIdx = 0; seqIdx < course.roundingSequence.length; seqIdx += 1) {
      const markId = course.roundingSequence[seqIdx]!;
      const markPos = markEnuMap.get(markId);
      if (!markPos) break;
      let bestIdx = -1;
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = searchFrom; i < pts.length; i += 1) {
        const d = Math.hypot(pts[i]!.x - markPos.x, pts[i]!.z - markPos.z);
        if (d < bestDist) {
          bestDist = d;
          bestIdx = i;
        } else if (bestIdx >= 0 && bestDist < 85 && d > bestDist + 35) {
          // Passed the mark rounding zone; lock this rounding and advance search window.
          break;
        }
      }
      if (bestIdx < 0 || bestDist > 140) {
        // Missed mark or retired: halt sequence so the boat is never scored as a finisher.
        break;
      }
      const rp = pts[bestIdx]!;
      const prevDt = bestIdx > 0 ? rp.timestampMs - pts[bestIdx - 1]!.timestampMs : 1000;
      const nextDt =
        bestIdx + 1 < pts.length ? pts[bestIdx + 1]!.timestampMs - rp.timestampMs : 1000;
      const elapsedS = Math.max(0, (rp.timestampMs - raceStartMs) / 1000);
      roundingsBySeq[seqIdx]!.push({
        boatId: tr.boatId,
        markId,
        sequenceIdx: seqIdx,
        roundingMs: rp.timestampMs,
        elapsedS,
        correctedS: correctedTimeS(elapsedS, meta.scheme, meta.rating),
        fixUncertaintyS: Math.max(0.5, Math.max(prevDt, nextDt) / 2000),
        scheme: meta.scheme,
        fleetClass: meta.fleetClass,
      });
      searchFrom = Math.min(pts.length - 1, bestIdx + 10);
    }
  }

  const rankScheme = (
    records: readonly MarkRoundingRecord[],
    scheme: "py" | "tcc",
  ): StandingRow[] =>
    records
      .filter((r) => r.scheme === scheme)
      .sort((a, b) => a.correctedS - b.correctedS)
      .map((rec, idx) => {
        const meta = boatMetaById[rec.boatId]!;
        return {
          boatId: rec.boatId,
          boatName: meta.boatName,
          fleetClass: meta.fleetClass,
          scheme: meta.scheme,
          rating: meta.rating,
          elapsedS: rec.elapsedS,
          correctedS: rec.correctedS,
          fixUncertaintyS: rec.fixUncertaintyS,
          position: idx + 1,
        };
      });

  const pyStandingsBySeq = roundingsBySeq.map((r) => rankScheme(r, "py"));
  const tccStandingsBySeq = roundingsBySeq.map((r) => rankScheme(r, "tcc"));
  const standingsBySeqAll = pyStandingsBySeq.map((pyRows, i) =>
    pyRows.length > 0 ? pyRows : tccStandingsBySeq[i]!,
  );
  const finishPy = pyStandingsBySeq[pyStandingsBySeq.length - 1] ?? [];
  const finishTcc = tccStandingsBySeq[tccStandingsBySeq.length - 1] ?? [];
  const finishStandings = finishPy.length > 0 ? finishPy : finishTcc;
  const windShifts = estimateWindShifts(sampleTimesMs, boatSamplesById, approxTwdDeg, raceStartMs);

  return {
    startMs,
    raceStartMs,
    raceStartSource,
    endMs,
    durationS,
    sampleTimesMs,
    boatSamplesById,
    roundingsBySeq,
    standingsBySeq: standingsBySeqAll[0] ?? [],
    standingsBySeqAll,
    standingsBySchemeBySeq: { py: pyStandingsBySeq, tcc: tccStandingsBySeq },
    finishStandings,
    finishStandingsByScheme: { py: finishPy, tcc: finishTcc },
    windShifts,
    boatMetaById,
  };
}

/**
 * Post-race advisory mark-room overlap evaluator respecting World Sailing RRS Rule 41,
 * RRS 2025-2028 Rule 18.2(a)(1)-(2) first-to-zone determination, nearer-boat 3-hull-length
 * zone sizing, and honest consumer GPS uncertainty rings (3.5 to 5.0 m per boat).
 */
export function evaluateMarkRoomIncident(
  analysis: FleetRaceAnalysis,
  course: SailingCourse,
  opts: {
    insideBoatId: string;
    outsideBoatId: string;
    markId: string;
    timestampMs: number;
    hullLengthM?: number;
    insideHullLengthM?: number;
    outsideHullLengthM?: number;
    clockSkewMs?: number;
  },
): MarkRoomVerdict {
  const skew = Math.max(-1500, Math.min(1500, opts.clockSkewMs ?? 0));
  const mark = course.marks.find((m) => m.id === opts.markId) ?? course.marks[0]!;
  const markPos = projectWgs84ToEnu(mark.lat, mark.lon, course.origin.lat, course.origin.lon);
  const insideHullM =
    opts.insideHullLengthM ??
    analysis.boatMetaById[opts.insideBoatId]?.hullLengthM ??
    opts.hullLengthM ??
    5.0;
  const outsideHullM =
    opts.outsideHullLengthM ??
    analysis.boatMetaById[opts.outsideBoatId]?.hullLengthM ??
    opts.hullLengthM ??
    5.0;
  const overlapSpanM = Math.max(insideHullM, outsideHullM);
  const maxPossibleZoneM = 3 * Math.max(insideHullM, outsideHullM);

  const findSample = (boatId: string, tMs: number): BoatSampleState | null => {
    const arr = analysis.boatSamplesById[boatId];
    if (!arr || arr.length === 0) return null;
    if (tMs < analysis.startMs - 1000 || tMs > analysis.endMs + 1000) {
      return null;
    }
    const rawIdx = (tMs - analysis.startMs) / 1000;
    const lo = Math.max(0, Math.min(arr.length - 1, Math.floor(rawIdx)));
    const hi = Math.max(0, Math.min(arr.length - 1, Math.ceil(rawIdx)));
    const a = arr[lo]!;
    const b = arr[hi]!;
    if (a.isDropout || b.isDropout) return a.isDropout ? a : b;
    if (lo === hi) return a;
    const f = Math.max(0, Math.min(1, rawIdx - lo));
    return {
      ...a,
      x: a.x + (b.x - a.x) * f,
      z: a.z + (b.z - a.z) * f,
      headingDeg: normDeg(a.headingDeg + angleDiffDeg(b.headingDeg, a.headingDeg) * f),
      headingValid: a.headingValid && b.headingValid,
      gpsErrorM: Math.max(a.gpsErrorM, b.gpsErrorM),
    };
  };

  const makeNotice = "POST-RACE ADVISORY ONLY · NOT OFFICIAL RACE COMMITTEE EVIDENCE" as const;

  const inside = findSample(opts.insideBoatId, opts.timestampMs);
  const outside = findSample(opts.outsideBoatId, opts.timestampMs + skew);
  if (!inside || !outside || inside.isDropout || outside.isDropout) {
    const fallbackHull = Math.min(insideHullM, outsideHullM);
    return {
      insideBoatId: opts.insideBoatId,
      outsideBoatId: opts.outsideBoatId,
      markId: mark.id,
      timestampMs: opts.timestampMs,
      clockSkewMs: skew,
      zoneRadiusM: 3 * fallbackHull,
      nearerBoatId: null,
      nearerHullLengthM: fallbackHull,
      firstToZoneBoatId: null,
      firstToZoneTimestampMs: null,
      firstToZoneStatus: "indeterminate_within_gps_error",
      rule18Basis: "none",
      markRoomEntitledBoatId: null,
      insideDistToMarkM: 0,
      outsideDistToMarkM: 0,
      separationM: 0,
      combinedErrorM: 10,
      verdict: "indeterminate_within_gps_error",
      advisoryNote: null,
      rule41Notice: makeNotice,
    };
  }

  const measureAt = (inS: BoatSampleState, outS: BoatSampleState) => {
    const dIn = Math.hypot(inS.x - markPos.x, inS.z - markPos.z);
    const dOut = Math.hypot(outS.x - markPos.x, outS.z - markPos.z);
    const exactTie = Math.abs(dIn - dOut) < 1e-6;
    const nearerIsInside = dIn <= dOut;
    const nearerBoatId = exactTie ? null : nearerIsInside ? opts.insideBoatId : opts.outsideBoatId;
    const nearerHullM = exactTie
      ? Math.min(insideHullM, outsideHullM)
      : nearerIsInside
        ? insideHullM
        : outsideHullM;
    const nearerErrM = exactTie
      ? Math.max(inS.gpsErrorM, outS.gpsErrorM)
      : nearerIsInside
        ? inS.gpsErrorM
        : outS.gpsErrorM;
    const zoneR = 3 * nearerHullM;
    const sep = Math.hypot(inS.x - outS.x, inS.z - outS.z);
    const cErr = inS.gpsErrorM + outS.gpsErrorM;
    const nearerAmbiguous =
      Math.abs(dIn - dOut) <= cErr && Math.abs(insideHullM - outsideHullM) > 1e-6;
    const outRad = outS.headingDeg * DEG_TO_RAD;
    const inRad = inS.headingDeg * DEG_TO_RAD;
    const alongInOnOut = (inS.x - outS.x) * Math.sin(outRad) + (inS.z - outS.z) * -Math.cos(outRad);
    const alongOutOnIn = (outS.x - inS.x) * Math.sin(inRad) + (outS.z - inS.z) * -Math.cos(inRad);
    return {
      dIn,
      dOut,
      minDist: Math.min(dIn, dOut),
      nearerIsInside,
      nearerBoatId,
      nearerHullM,
      nearerErrM,
      zoneR,
      sep,
      cErr,
      nearerAmbiguous,
      alongInOnOut,
      alongOutOnIn,
    };
  };

  const now = measureAt(inside, outside);
  const nowMaxZone = now.nearerAmbiguous ? maxPossibleZoneM : now.zoneR;
  if (now.minDist > nowMaxZone + now.cErr) {
    return {
      insideBoatId: opts.insideBoatId,
      outsideBoatId: opts.outsideBoatId,
      markId: mark.id,
      timestampMs: opts.timestampMs,
      clockSkewMs: skew,
      zoneRadiusM: Math.round(now.zoneR * 10) / 10,
      nearerBoatId: now.nearerBoatId,
      nearerHullLengthM: now.nearerHullM,
      firstToZoneBoatId: null,
      firstToZoneTimestampMs: null,
      firstToZoneStatus: "outside_zone",
      rule18Basis: "none",
      markRoomEntitledBoatId: null,
      insideDistToMarkM: Math.round(now.dIn * 10) / 10,
      outsideDistToMarkM: Math.round(now.dOut * 10) / 10,
      separationM: Math.round(now.sep * 10) / 10,
      combinedErrorM: Math.round(now.cErr * 10) / 10,
      verdict: "outside_zone",
      advisoryNote: null,
      rule41Notice: makeNotice,
    };
  }

  // Trace backward through the current mark approach (up to 180 s) to find when the first boat entered the zone.
  const scanStartLimit = Math.max(analysis.startMs, opts.timestampMs - 180_000);
  let outsideStartT: number | null = null;
  for (let t = opts.timestampMs - 1000; t >= scanStartLimit; t -= 1000) {
    const inS = findSample(opts.insideBoatId, t);
    const outS = findSample(opts.outsideBoatId, t + skew);
    if (!inS || !outS || inS.isDropout || outS.isDropout) break;
    const m = measureAt(inS, outS);
    if (m.minDist > maxPossibleZoneM + m.cErr) {
      outsideStartT = t;
      break;
    }
  }

  let verdict: MarkRoomVerdict["verdict"] = "indeterminate_within_gps_error";
  let zoneRadiusM = now.zoneR;
  let nearerBoatId: string | null = now.nearerBoatId;
  let nearerHullLengthM = now.nearerHullM;
  let firstToZoneBoatId: string | null = null;
  let firstToZoneTimestampMs: number | null = null;
  let firstToZoneStatus: MarkRoomVerdict["firstToZoneStatus"] = "not_observed";
  let rule18Basis: MarkRoomVerdict["rule18Basis"] = "none";
  let markRoomEntitledBoatId: string | null = null;
  let advisoryNote: string | null = null;

  if (outsideStartT !== null) {
    // Observed continuous approach from outside the zone -> apply RRS 2025-2028 Rule 18.2(a)(1)-(2).
    let entryM: ReturnType<typeof measureAt> | null = null;
    let entryIn: BoatSampleState | null = null;
    let entryOut: BoatSampleState | null = null;
    let confirmedInZone = false;

    const sampleStepTs: number[] = [];
    for (let t = outsideStartT + 1000; t < opts.timestampMs; t += 1000) {
      sampleStepTs.push(t);
    }
    sampleStepTs.push(opts.timestampMs);

    for (const t of sampleStepTs) {
      const inS = findSample(opts.insideBoatId, t);
      const outS = findSample(opts.outsideBoatId, t + skew);
      if (!inS || !outS || inS.isDropout || outS.isDropout) continue;
      const m = measureAt(inS, outS);
      if (entryM === null && m.minDist <= m.zoneR) {
        entryM = m;
        entryIn = inS;
        entryOut = outS;
        firstToZoneTimestampMs = t;
      }
      if (entryM !== null && m.minDist <= m.zoneR - m.nearerErrM) {
        confirmedInZone = true;
      }
    }

    if (entryM !== null && entryIn !== null && entryOut !== null && confirmedInZone) {
      zoneRadiusM = entryM.zoneR;
      nearerBoatId = entryM.nearerBoatId;
      nearerHullLengthM = entryM.nearerHullM;

      if (
        entryM.dOut - entryM.dIn > entryM.cErr &&
        entryM.dOut - entryOut.gpsErrorM > entryM.zoneR
      ) {
        firstToZoneStatus = "inside_first";
        firstToZoneBoatId = opts.insideBoatId;
      } else if (
        entryM.dIn - entryM.dOut > entryM.cErr &&
        entryM.dIn - entryIn.gpsErrorM > entryM.zoneR
      ) {
        firstToZoneStatus = "outside_first";
        firstToZoneBoatId = opts.outsideBoatId;
      } else {
        firstToZoneStatus = "indeterminate_within_gps_error";
        firstToZoneBoatId = null;
      }

      // Without verified true wind direction, divergent headings (>=45°) cannot exclude RRS 18.1(a).
      if (hasDivergentApproachHeadings(entryIn, entryOut)) {
        verdict = "indeterminate_within_gps_error";
        rule18Basis = "none";
        markRoomEntitledBoatId = null;
        advisoryNote =
          "Boats converge at divergent headings (≥45°) without verified true wind direction; RRS 18.1(a) opposite-tack beat exclusion may apply.";
      } else if (
        !entryIn.headingValid ||
        !entryOut.headingValid ||
        entryM.nearerAmbiguous ||
        entryM.sep <= entryM.cErr ||
        Math.abs(entryM.alongInOnOut + overlapSpanM) <= entryM.cErr ||
        Math.abs(entryM.alongInOnOut - overlapSpanM) <= entryM.cErr ||
        Math.abs(entryM.alongOutOnIn + overlapSpanM) <= entryM.cErr ||
        Math.abs(entryM.alongOutOnIn - overlapSpanM) <= entryM.cErr
      ) {
        verdict = "indeterminate_within_gps_error";
      } else if (
        entryM.alongInOnOut > overlapSpanM + entryM.cErr &&
        entryM.alongOutOnIn < -(overlapSpanM + entryM.cErr)
      ) {
        if (firstToZoneStatus === "inside_first") {
          verdict = "clear_ahead";
          rule18Basis = "18.2(a)(2)";
          markRoomEntitledBoatId = opts.insideBoatId;
        } else {
          verdict = "indeterminate_within_gps_error";
        }
      } else if (
        entryM.alongInOnOut < -(overlapSpanM + entryM.cErr) &&
        entryM.alongOutOnIn > overlapSpanM + entryM.cErr
      ) {
        if (firstToZoneStatus === "outside_first") {
          verdict = "clear_astern";
          rule18Basis = "18.2(a)(2)";
          markRoomEntitledBoatId = opts.outsideBoatId;
        } else {
          verdict = "indeterminate_within_gps_error";
        }
      } else if (
        Math.abs(entryM.alongInOnOut) < overlapSpanM - entryM.cErr &&
        Math.abs(entryM.alongOutOnIn) < overlapSpanM - entryM.cErr
      ) {
        // Symmetric GPS honesty: only award overlap entitlement when inside/outside resolves beyond GPS error.
        if (entryM.dOut - entryM.dIn > entryM.cErr) {
          verdict = "overlap_established";
          rule18Basis = "18.2(a)(1)";
          markRoomEntitledBoatId = opts.insideBoatId;
        } else if (entryM.dIn - entryM.dOut > entryM.cErr) {
          verdict = "overlap_established";
          rule18Basis = "18.2(a)(1)";
          markRoomEntitledBoatId = opts.outsideBoatId;
        } else {
          verdict = "indeterminate_within_gps_error";
          rule18Basis = "none";
          markRoomEntitledBoatId = null;
        }
      } else {
        verdict = "indeterminate_within_gps_error";
      }
    } else {
      firstToZoneStatus = "indeterminate_within_gps_error";
      verdict = "indeterminate_within_gps_error";
    }
  } else {
    // Zone entry occurred before track start (or synthetic snapshot): evaluate instantaneous overlap with nearer-boat zone.
    const zoneMargin = Math.abs(now.minDist - now.zoneR);
    if (hasDivergentApproachHeadings(inside, outside)) {
      verdict = "indeterminate_within_gps_error";
      rule18Basis = "none";
      markRoomEntitledBoatId = null;
      advisoryNote =
        "Boats converge at divergent headings (≥45°) without verified true wind direction; RRS 18.1(a) opposite-tack beat exclusion may apply.";
    } else if (
      !inside.headingValid ||
      !outside.headingValid ||
      now.nearerAmbiguous ||
      now.sep <= now.cErr ||
      zoneMargin <= now.cErr ||
      Math.abs(now.alongInOnOut + overlapSpanM) <= now.cErr ||
      Math.abs(now.alongInOnOut - overlapSpanM) <= now.cErr ||
      Math.abs(now.alongOutOnIn + overlapSpanM) <= now.cErr ||
      Math.abs(now.alongOutOnIn - overlapSpanM) <= now.cErr
    ) {
      verdict = "indeterminate_within_gps_error";
    } else if (
      now.alongInOnOut > overlapSpanM + now.cErr &&
      now.alongOutOnIn < -(overlapSpanM + now.cErr)
    ) {
      verdict = "clear_ahead";
    } else if (
      now.alongInOnOut < -(overlapSpanM + now.cErr) &&
      now.alongOutOnIn > overlapSpanM + now.cErr
    ) {
      verdict = "clear_astern";
    } else if (
      Math.abs(now.alongInOnOut) < overlapSpanM - now.cErr &&
      Math.abs(now.alongOutOnIn) < overlapSpanM - now.cErr &&
      Math.abs(now.dIn - now.dOut) > now.cErr
    ) {
      verdict = "overlap_established";
    } else {
      verdict = "indeterminate_within_gps_error";
    }
  }

  return {
    insideBoatId: opts.insideBoatId,
    outsideBoatId: opts.outsideBoatId,
    markId: mark.id,
    timestampMs: opts.timestampMs,
    clockSkewMs: skew,
    zoneRadiusM: Math.round(zoneRadiusM * 10) / 10,
    nearerBoatId,
    nearerHullLengthM,
    firstToZoneBoatId,
    firstToZoneTimestampMs,
    firstToZoneStatus,
    rule18Basis,
    markRoomEntitledBoatId,
    insideDistToMarkM: Math.round(now.dIn * 10) / 10,
    outsideDistToMarkM: Math.round(now.dOut * 10) / 10,
    separationM: Math.round(now.sep * 10) / 10,
    combinedErrorM: Math.round(now.cErr * 10) / 10,
    verdict,
    advisoryNote,
    rule41Notice: makeNotice,
  };
}
