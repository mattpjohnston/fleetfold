import { parseCsvRows } from "./csv.ts";
import type { CourseMark, GeoPoint, SailingCourse } from "./sailingEngine.ts";

const EARTH_R = 6_371_000;
const D2R = Math.PI / 180;
const DEC_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;

function coord(v: unknown, max: number): number | null {
  if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) <= max ? v : null;
  if (typeof v !== "string" || !DEC_RE.test(v.trim())) return null;
  const n = Number(v.trim());
  return Number.isFinite(n) && Math.abs(n) <= max ? n : null;
}

function geo(v: unknown): GeoPoint | null {
  const r = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  const lat = coord(r?.lat, 90);
  const lon = coord(r?.lon ?? r?.lng, 180);
  return lat !== null && lon !== null ? { lat, lon } : null;
}

function defaultStartLine(marks: readonly CourseMark[]): [GeoPoint, GeoPoint] {
  const [first, base] = [marks[0]!, marks[marks.length - 1]!];
  const cosLat = Math.max(0.05, Math.cos(base.lat * D2R));
  const [dE, dN] = [
    (first.lon - base.lon) * D2R * EARTH_R * cosLat,
    (first.lat - base.lat) * D2R * EARTH_R,
  ];
  const d = Math.hypot(dE, dN);
  const [ux, uy] = d > 1 ? [dE / d, dN / d] : [0, 1];
  const pt = (e: number, n: number): GeoPoint => ({
    lat: base.lat + n / (EARTH_R * D2R),
    lon: base.lon + e / (EARTH_R * D2R * cosLat),
  });
  return [pt(-ux * 80 + uy * 60, -uy * 80 - ux * 60), pt(-ux * 80 - uy * 60, -uy * 80 + ux * 60)];
}

const toSide = (v: unknown): "port" | "starboard" =>
  /^(?:starboard|stbd|s)$/i.test(typeof v === "string" ? v.trim() : "") ? "starboard" : "port";

function buildCourse(
  name: string,
  marks: CourseMark[],
  startLine?: readonly [GeoPoint, GeoPoint],
  origin?: GeoPoint,
  roundingSequence?: string[],
  shorelinePolygons: GeoPoint[][] = [],
  chartAttribution?: string,
): SailingCourse {
  if (marks.length === 0) throw new Error("Course must define at least one mark.");
  const ids = new Set<string>();
  for (const m of marks) {
    if (!m.id) throw new Error("Each course mark must have a non-empty id.");
    if (ids.has(m.id)) throw new Error(`Duplicate course mark id "${m.id}".`);
    ids.add(m.id);
  }
  const seq = roundingSequence?.length ? roundingSequence : marks.map((m) => m.id);
  for (const id of seq) {
    if (!ids.has(id)) throw new Error(`Rounding sequence references unknown mark "${id}".`);
  }
  const line = startLine ?? defaultStartLine(marks);
  const pts = [...line, ...marks];
  const orig = origin ?? {
    lat: pts.reduce((a, p) => a + p.lat, 0) / pts.length,
    lon: pts.reduce((a, p) => a + p.lon, 0) / pts.length,
  };
  const attr = chartAttribution?.trim() || "Custom club course marks · NOT FOR NAVIGATION";
  return {
    name: name.trim() || "Custom Club Course",
    origin: orig,
    startLine: line,
    marks,
    roundingSequence: seq,
    shorelinePolygons,
    chartAttribution: /not for navigation/i.test(attr) ? attr : `${attr} · NOT FOR NAVIGATION`,
  };
}

function parseCourseJson(text: string): SailingCourse {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid course JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const obj = Array.isArray(raw) ? { marks: raw } : (raw as Record<string, unknown> | null);
  if (!obj || typeof obj !== "object" || !Array.isArray(obj.marks)) {
    throw new Error('Course JSON must be an array of marks or an object with a "marks" array.');
  }
  const marks: CourseMark[] = obj.marks.map((item, idx) => {
    const r = item && typeof item === "object" ? (item as Record<string, unknown>) : null;
    const id = typeof r?.id === "string" ? r.id.trim() : "";
    const g = geo(r);
    if (!id || !g)
      throw new Error(`Invalid mark at index ${idx}: requires id and decimal lat/lon.`);
    return {
      id,
      label: (typeof r?.label === "string" && r.label.trim()) || id,
      lat: g.lat,
      lon: g.lon,
      roundingSide: toSide(r?.roundingSide ?? r?.side),
    };
  });
  const pts = (v: unknown, lbl: string) => {
    if (!Array.isArray(v)) throw new Error(`Invalid ${lbl}.`);
    return v.map((p, i) => {
      const g = geo(p);
      if (!g) throw new Error(`Invalid ${lbl} point at index ${i}.`);
      return g;
    });
  };
  const sl = obj.startLine !== undefined ? pts(obj.startLine, "startLine") : undefined;
  if (sl && sl.length !== 2) throw new Error("Course startLine must have 2 points.");
  const origin = obj.origin === undefined ? undefined : (geo(obj.origin) ?? undefined);
  if (obj.origin !== undefined && !origin) throw new Error("Invalid course origin lat/lon.");
  const seq = obj.roundingSequence;
  if (
    seq !== undefined &&
    (!Array.isArray(seq) || !seq.every((s) => typeof s === "string" && s.trim()))
  )
    throw new Error("Course roundingSequence must be an array of mark IDs.");
  if (obj.shorelinePolygons !== undefined && !Array.isArray(obj.shorelinePolygons))
    throw new Error("Invalid shorelinePolygons.");
  const polys = Array.isArray(obj.shorelinePolygons)
    ? obj.shorelinePolygons.map((p, i) => pts(p, `shorelinePolygons[${i}]`))
    : [];
  return buildCourse(
    typeof obj.name === "string" ? obj.name : "Custom Club Course",
    marks,
    sl ? [sl[0]!, sl[1]!] : undefined,
    origin,
    seq ? (seq as string[]).map((s) => s.trim()) : undefined,
    polys,
    typeof obj.chartAttribution === "string" ? obj.chartAttribution : undefined,
  );
}

function parseCourseCsv(text: string): SailingCourse {
  const rows = parseCsvRows(text);
  if (rows.length < 2) throw new Error("Course CSV requires a header row and at least one mark.");
  const hdrs = rows[0]!.map((h) => h.trim().toLowerCase());
  const idx = (...names: string[]) => hdrs.findIndex((h) => names.includes(h));
  const [idC, lblC, latC, lonC, sideC, roleC, seqC, ordC] = [
    idx("id", "mark", "mark_id", "code"),
    idx("label", "name"),
    idx("lat", "latitude"),
    idx("lon", "lng", "longitude"),
    idx("rounding_side", "roundingside", "side", "rounding"),
    idx("role", "type"),
    idx("sequence", "rounding_sequence"),
    idx("order", "mark_order", "seq_order"),
  ];
  if (idC < 0 || latC < 0 || lonC < 0) throw new Error("Course CSV requires id, lat, lon.");
  const ordered: { mark: CourseMark; order: number; row: number }[] = [];
  const startPts: GeoPoint[] = [];
  let seq: string[] | undefined;
  for (let i = 1; i < rows.length; i += 1) {
    const c = rows[i]!;
    const [lat, lon] = [coord(c[latC], 90), coord(c[lonC], 180)];
    if (lat === null || lon === null)
      throw new Error(`Invalid decimal coordinates on CSV row ${i + 1}.`);
    if (/^start(?:_pin|_comm)?$/i.test(roleC >= 0 ? (c[roleC] ?? "") : "")) {
      startPts.push({ lat, lon });
      continue;
    }
    const id = c[idC] ?? "";
    if (!id) throw new Error(`Missing mark id on CSV row ${i + 1}.`);
    const rawOrd = ordC >= 0 ? (c[ordC] ?? "").trim() : "";
    if (rawOrd && !/^\d+$/.test(rawOrd))
      throw new Error(`Invalid order "${rawOrd}" on CSV row ${i + 1}.`);
    ordered.push({
      mark: {
        id,
        label: (lblC >= 0 ? c[lblC] : "") || id,
        lat,
        lon,
        roundingSide: toSide(sideC >= 0 ? c[sideC] : undefined),
      },
      order: rawOrd ? Number.parseInt(rawOrd, 10) : 1e9,
      row: i,
    });
    const rawSeq = seqC >= 0 ? (c[seqC] ?? "").trim() : "";
    if (rawSeq && !seq) seq = rawSeq.split(/[\s,;|>]+/).filter(Boolean);
  }
  if (startPts.length === 1) throw new Error("Course CSV start line requires 2 start rows.");
  const marks = ordered.sort((a, b) => a.order - b.order || a.row - b.row).map((o) => o.mark);
  const line = startPts.length >= 2 ? ([startPts[0]!, startPts[1]!] as const) : undefined;
  return buildCourse("Custom Club Course", marks, line, undefined, seq);
}

/** Parses a custom club course from JSON or CSV, enforcing NOT FOR NAVIGATION attribution. */
export function parseCourseText(text: string, formatHint?: "json" | "csv"): SailingCourse {
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new Error("Course file is empty.");
  return formatHint === "json" || (formatHint !== "csv" && /^[{[]/.test(trimmed))
    ? parseCourseJson(trimmed)
    : parseCourseCsv(trimmed);
}
