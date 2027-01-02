import { readFileSync } from "node:fs";
import path from "node:path";
import { CARRICKFERGUS_COURSE, generateSyntheticFleet } from "../data/carrickfergusDemo.ts";
import { parseCourseText } from "../lib/courseParser.ts";
import {
  computeCourseWaterGeofence,
  evaluateFleetRace,
  evaluateMarkRoomIncident,
  type FleetRaceAnalysis,
  type HandicapEntry,
  inferUploadClipWindow,
  type MarkRoomVerdict,
  parseGunUtcOverride,
  parseHandicapCsv,
  projectWgs84ToEnu,
  type SailingCourse,
} from "../lib/sailingEngine.ts";
import {
  clipAndSanitizeTrack,
  parseCsvTrack,
  parseFitTrack,
  parseGpxTrack,
  parseUtcTimestampMs,
  type RawTrackPoint,
  type SanitizedTrack,
} from "../lib/trackParsers.ts";

const CLI_VERSION = "0.1.0";
const RULE_41_NOTICE = "POST-RACE ADVISORY ONLY · NOT OFFICIAL RACE COMMITTEE EVIDENCE" as const;

export interface CliResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

interface ParsedAnalyzeArgs {
  demoBoats: 24 | 60 | null;
  trackPaths: string[];
  coursePath: string | null;
  handicapsPath: string | null;
  gunUtc: string | null;
  protestPair: [string, string] | null;
  protestMarkId: string | null;
  atSpec: string | null;
  skewMs: number;
  json: boolean;
}

function usageText(): string {
  return [
    "FleetFold — Zero-server post-race club sailing analysis CLI",
    "",
    "Usage:",
    "  fleetfold analyze [tracks...] [options]",
    "",
    "Inputs:",
    "  --demo [24|60]          Analyze bundled synthetic Carrickfergus demo fleet",
    "  -t, --track <path>      Track file (.gpx, .fit, or .csv); repeatable",
    "  -c, --course <path>     Custom club course marks file (.json or .csv)",
    "      --marks <path>      Alias for --course",
    "  -H, --handicaps <path>  Club handicap CSV (Sailwave CSV compatible)",
    "      --gun <HH:MM[:SS]>  Strict UTC race start gun override (00:00:00-23:59:59)",
    "",
    "Protest-zone analysis (RRS 2025-2028 Rule 18.2(a)(1)-(2)):",
    "      --protest <in,out>  Evaluate mark-room incident for insideBoat,outsideBoat",
    "      --mark <id>         Mark ID to evaluate (defaults to first rounding mark)",
    "      --at <iso|sec>      Timestamp (ISO-8601 UTC) or elapsed seconds from gun",
    "      --skew-ms <int>     Cross-watch clock skew in [-1500, 1500] ms (default 0)",
    "",
    "Output & meta:",
    "      --json              Emit deterministic JSON report to stdout",
    "  -h, --help              Show this help",
    "  -V, --version           Print version",
    "",
    "Exit codes:",
    "  0  Success (or determinate protest verdict)",
    "  1  Runtime / file I/O error",
    "  2  Usage / validation error",
    "  3  Explicit --protest verdict is indeterminate_within_gps_error",
    "",
  ].join("\n");
}

function parseAnalyzeArgs(args: readonly string[]): ParsedAnalyzeArgs | CliResult {
  const out: ParsedAnalyzeArgs = {
    demoBoats: null,
    trackPaths: [],
    coursePath: null,
    handicapsPath: null,
    gunUtc: null,
    protestPair: null,
    protestMarkId: null,
    atSpec: null,
    skewMs: 0,
    json: false,
  };

  let positionalOnly = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!positionalOnly && arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (positionalOnly || !arg.startsWith("-")) {
      out.trackPaths.push(arg);
      continue;
    }
    const nextVal = (flag: string): string | null => {
      if (i + 1 >= args.length) return null;
      const val = args[i + 1]!;
      if (val.startsWith("-") && flag !== "--skew-ms" && flag !== "--at") return null;
      i += 1;
      return val;
    };

    if (arg === "-h" || arg === "--help") {
      return { exitCode: 0, stdout: usageText(), stderr: "" };
    }
    if (arg === "-V" || arg === "--version") {
      return { exitCode: 0, stdout: `fleetfold ${CLI_VERSION}\n`, stderr: "" };
    }
    if (arg === "--json") {
      out.json = true;
      continue;
    }
    if (arg === "--demo") {
      const peek = args[i + 1];
      if (peek === "24" || peek === "60") {
        out.demoBoats = peek === "60" ? 60 : 24;
        i += 1;
      } else {
        out.demoBoats = 24;
      }
      continue;
    }
    if (arg === "-t" || arg === "--track") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: `Missing file path after ${arg}.\n` };
      out.trackPaths.push(v);
      continue;
    }
    if (arg === "-c" || arg === "--course" || arg === "--marks") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: `Missing file path after ${arg}.\n` };
      out.coursePath = v;
      continue;
    }
    if (arg === "-H" || arg === "--handicaps") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: `Missing file path after ${arg}.\n` };
      out.handicapsPath = v;
      continue;
    }
    if (arg === "--gun") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: "Missing UTC time after --gun.\n" };
      out.gunUtc = v;
      continue;
    }
    if (arg === "--protest") {
      const v = nextVal(arg);
      if (!v) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: "Missing insideBoat,outsideBoat pair after --protest.\n",
        };
      }
      const parts = v.split(",").map((p) => p.trim());
      if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid --protest value "${v}": expected "insideBoat,outsideBoat".\n`,
        };
      }
      out.protestPair = [parts[0], parts[1]];
      continue;
    }
    if (arg === "--mark") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: "Missing mark ID after --mark.\n" };
      out.protestMarkId = v;
      continue;
    }
    if (arg === "--at") {
      const v = nextVal(arg);
      if (!v) return { exitCode: 2, stdout: "", stderr: "Missing timestamp/seconds after --at.\n" };
      out.atSpec = v;
      continue;
    }
    if (arg === "--skew-ms") {
      const v = nextVal(arg);
      if (!v || !/^-?\d+$/.test(v)) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid --skew-ms value "${v ?? ""}": expected integer in [-1500, 1500].\n`,
        };
      }
      const n = Number.parseInt(v, 10);
      if (n < -1500 || n > 1500) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Out-of-range --skew-ms ${n}: expected integer in [-1500, 1500].\n`,
        };
      }
      out.skewMs = n;
      continue;
    }
    return {
      exitCode: 2,
      stdout: "",
      stderr: `Unknown option "${arg}". Run "fleetfold analyze --help" for usage.\n`,
    };
  }
  return out;
}

function findAutoEncounterTimestampMs(
  analysis: FleetRaceAnalysis,
  course: SailingCourse,
  insideBoatId: string,
  outsideBoatId: string,
  markId: string,
): number {
  const mark = course.marks.find((m) => m.id === markId) ?? course.marks[0]!;
  const markPos = projectWgs84ToEnu(mark.lat, mark.lon, course.origin.lat, course.origin.lon);
  const inArr = analysis.boatSamplesById[insideBoatId] ?? [];
  const outArr = analysis.boatSamplesById[outsideBoatId] ?? [];
  const inHull = analysis.boatMetaById[insideBoatId]?.hullLengthM ?? 5.0;
  const outHull = analysis.boatMetaById[outsideBoatId]?.hullLengthM ?? 5.0;
  const maxZone = 3 * Math.max(inHull, outHull);

  let bestZoneTs: number | null = null;
  let bestZoneScore = Number.POSITIVE_INFINITY;
  let bestFallbackTs = analysis.sampleTimesMs[0] ?? analysis.startMs;
  let bestFallbackDist = Number.POSITIVE_INFINITY;

  for (let i = 0; i < analysis.sampleTimesMs.length; i += 1) {
    const a = inArr[i];
    const b = outArr[i];
    if (!a || !b || a.isDropout || b.isDropout) continue;
    const dIn = Math.hypot(a.x - markPos.x, a.z - markPos.z);
    const dOut = Math.hypot(b.x - markPos.x, b.z - markPos.z);
    const minD = Math.min(dIn, dOut);
    const maxD = Math.max(dIn, dOut);
    const cErr = a.gpsErrorM + b.gpsErrorM;
    if (minD < bestFallbackDist) {
      bestFallbackDist = minD;
      bestFallbackTs = analysis.sampleTimesMs[i]!;
    }
    if (minD <= maxZone + cErr && maxD < bestZoneScore) {
      bestZoneScore = maxD;
      bestZoneTs = analysis.sampleTimesMs[i]!;
    }
  }
  return bestZoneTs ?? bestFallbackTs;
}

function parseAtSpecMs(spec: string, analysis: FleetRaceAnalysis): number | null {
  if (/^-?\d+(?:\.\d+)?$/.test(spec.trim())) {
    return Math.round(analysis.raceStartMs + Number.parseFloat(spec.trim()) * 1000);
  }
  const parsed = parseUtcTimestampMs(spec);
  return Number.isFinite(parsed) ? parsed : null;
}

function summarizeWindShifts(analysis: FleetRaceAnalysis) {
  const ok = analysis.windShifts.filter((w) => w.status === "ok");
  let maxAbsShiftDeg: number | null = null;
  for (const w of ok) {
    if (w.shiftFromStartDeg !== null) {
      const a = Math.abs(w.shiftFromStartDeg);
      if (maxAbsShiftDeg === null || a > maxAbsShiftDeg) maxAbsShiftDeg = a;
    }
  }
  return {
    okWindows: ok.length,
    insufficientWindows: analysis.windShifts.length - ok.length,
    baselineTwdDeg: ok[0]?.inferredTwdDeg ?? null,
    finalTwdDeg: ok[ok.length - 1]?.inferredTwdDeg ?? null,
    maxAbsShiftDeg: maxAbsShiftDeg !== null ? Math.round(maxAbsShiftDeg * 10) / 10 : null,
    windows: analysis.windShifts,
  };
}

function formatProtestPayload(verdict: MarkRoomVerdict, course: SailingCourse) {
  const mark = course.marks.find((m) => m.id === verdict.markId);
  return {
    ...verdict,
    markLabel: mark?.label ?? verdict.markId,
    evaluatedAtIso: new Date(verdict.timestampMs).toISOString(),
    firstToZoneIso:
      verdict.firstToZoneTimestampMs !== null
        ? new Date(verdict.firstToZoneTimestampMs).toISOString()
        : null,
  };
}

function formatTextSummary(payload: {
  isSynthetic: boolean;
  syntheticNotice: string | null;
  course: SailingCourse;
  race: {
    raceStartIso: string;
    raceStartSource: string;
    durationS: number;
    boatCount: number;
  };
  standings: {
    py: { position: number; boatId: string; rating: number; correctedS: number }[];
    tcc: { position: number; boatId: string; rating: number; correctedS: number }[];
  };
  windShifts: ReturnType<typeof summarizeWindShifts>;
  protest: ReturnType<typeof formatProtestPayload> | null;
  skippedFiles: { file: string; reason: string }[];
}): string {
  const lines: string[] = [
    `FleetFold Analysis — ${payload.course.name}`,
    payload.isSynthetic && payload.syntheticNotice
      ? `Notice: ${payload.syntheticNotice}`
      : "Notice: User tracks · Biometrics stripped · Geofence clipped",
    `Rule 41: ${RULE_41_NOTICE}`,
    `Chart: ${payload.course.chartAttribution}`,
    `Race: ${payload.race.boatCount} boats · ${payload.race.durationS}s · Start ${payload.race.raceStartIso} (${payload.race.raceStartSource})`,
  ];
  if (payload.skippedFiles.length > 0) {
    lines.push(
      `Skipped (${payload.skippedFiles.length}): ${payload.skippedFiles.map((s) => `${s.file} (${s.reason})`).join(", ")}`,
    );
  }
  if (payload.windShifts.okWindows > 0) {
    lines.push(
      `Wind shifts: ${payload.windShifts.okWindows} ok / ${payload.windShifts.insufficientWindows} abstained · Baseline ${payload.windShifts.baselineTwdDeg}° → Final ${payload.windShifts.finalTwdDeg}° (max shift ${payload.windShifts.maxAbsShiftDeg}°)`,
    );
  } else {
    lines.push(
      `Wind shifts: abstained across all ${payload.windShifts.insufficientWindows} windows (insufficient upwind tacks)`,
    );
  }
  const pyTop = payload.standings.py.slice(0, 3);
  if (pyTop.length > 0) {
    lines.push(
      `PY Top ${pyTop.length}: ${pyTop.map((r) => `P${r.position} ${r.boatId} (${r.correctedS.toFixed(1)}s)`).join(", ")}`,
    );
  }
  const tccTop = payload.standings.tcc.slice(0, 3);
  if (tccTop.length > 0) {
    lines.push(
      `TCC Top ${tccTop.length}: ${tccTop.map((r) => `P${r.position} ${r.boatId} (${r.correctedS.toFixed(1)}s)`).join(", ")}`,
    );
  }
  if (payload.protest) {
    const p = payload.protest;
    lines.push(
      `Protest (${p.markId}): ${p.insideBoatId} vs ${p.outsideBoatId} -> ${p.verdict} · Zone ${p.zoneRadiusM.toFixed(1)}m (3x ${p.nearerBoatId ?? "n/a"}) · First to zone: ${p.firstToZoneBoatId ?? p.firstToZoneStatus}${p.rule18Basis !== "none" ? ` · RRS ${p.rule18Basis}` : ""}${p.advisoryNote ? ` · ${p.advisoryNote}` : ""}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function runCli(argv: readonly string[]): CliResult {
  if (argv.length === 0 || argv[0] === "-h" || argv[0] === "--help") {
    return { exitCode: 0, stdout: usageText(), stderr: "" };
  }
  if (argv[0] === "-V" || argv[0] === "--version") {
    return { exitCode: 0, stdout: `fleetfold ${CLI_VERSION}\n`, stderr: "" };
  }
  if (argv[0] !== "analyze") {
    return {
      exitCode: 2,
      stdout: "",
      stderr: `Unknown command "${argv[0]}". Expected "analyze". Run "fleetfold --help" for usage.\n`,
    };
  }

  const parsed = parseAnalyzeArgs(argv.slice(1));
  if ("exitCode" in parsed) return parsed;

  if (parsed.demoBoats !== null && parsed.trackPaths.length > 0) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Cannot combine --demo with track file paths.\n",
    };
  }
  if (parsed.demoBoats !== null && (parsed.coursePath !== null || parsed.handicapsPath !== null)) {
    return {
      exitCode: 2,
      stdout: "",
      stderr: "Cannot combine --demo with --course/--marks or --handicaps.\n",
    };
  }
  if (parsed.demoBoats === null && parsed.trackPaths.length === 0) {
    return {
      exitCode: 2,
      stdout: "",
      stderr:
        'Provide --demo or at least one track file (.gpx, .fit, .csv). Run "fleetfold analyze --help" for usage.\n',
    };
  }

  let course: SailingCourse = CARRICKFERGUS_COURSE;
  let courseSource: "custom" | "default_carrickfergus" = "default_carrickfergus";
  if (parsed.coursePath) {
    let courseText: string;
    try {
      courseText = readFileSync(parsed.coursePath, "utf8");
    } catch (err) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Failed to read course file: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }
    try {
      const ext = path.extname(parsed.coursePath).toLowerCase();
      course = parseCourseText(
        courseText,
        ext === ".json" ? "json" : ext === ".csv" ? "csv" : undefined,
      );
      courseSource = "custom";
    } catch (err) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Failed to parse course: ${err instanceof Error ? err.message : String(err)}\n`,
      };
    }
  }

  let tracks: SanitizedTrack[] = [];
  let handicaps: HandicapEntry[] = [];
  const skippedFiles: { file: string; reason: string }[] = [];
  let isSynthetic = false;
  let demoIncidentMs: number | null = null;
  let explicitGunMs: number | undefined;

  if (parsed.demoBoats !== null) {
    const fix = generateSyntheticFleet(parsed.demoBoats);
    course = fix.course;
    tracks = fix.tracks;
    handicaps = fix.handicaps;
    isSynthetic = true;
    demoIncidentMs = fix.incidentTimestampMs;
  } else {
    if (parsed.handicapsPath) {
      try {
        handicaps = parseHandicapCsv(readFileSync(parsed.handicapsPath, "utf8"));
      } catch (err) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Failed to read handicaps CSV: ${err instanceof Error ? err.message : String(err)}\n`,
        };
      }
      if (handicaps.length === 0) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: "No valid handicap rows found in handicaps CSV.\n",
        };
      }
    }

    const rawByBoat: { boatId: string; fileName: string; raw: RawTrackPoint[] }[] = [];
    const usedIds = new Map<string, number>();
    const allocateBoatId = (rawId: string) => {
      const n = (usedIds.get(rawId) ?? 0) + 1;
      usedIds.set(rawId, n);
      return n === 1 ? rawId : `${rawId}#${n}`;
    };

    for (const filePath of parsed.trackPaths) {
      const fileName = path.basename(filePath);
      const baseId = fileName.replace(/\.(gpx|fit|csv)$/i, "").toUpperCase();
      const ext = path.extname(filePath).toLowerCase();
      if (ext !== ".fit" && ext !== ".csv" && ext !== ".gpx") {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Unsupported track format "${ext || "unknown"}" for "${fileName}". Expected .gpx, .fit, or .csv.\n`,
        };
      }
      let fileBuf: Buffer;
      try {
        fileBuf = readFileSync(filePath);
      } catch (err) {
        return {
          exitCode: 1,
          stdout: "",
          stderr: `Failed to read track "${fileName}": ${err instanceof Error ? err.message : String(err)}\n`,
        };
      }
      try {
        if (ext === ".fit") {
          const ab = Uint8Array.from(fileBuf).buffer;
          const raw = parseFitTrack(ab, allocateBoatId(baseId));
          if (raw.length > 0) rawByBoat.push({ boatId: raw[0]!.boatId, fileName, raw });
          else skippedFiles.push({ file: fileName, reason: "empty" });
        } else if (ext === ".csv") {
          const rawAll = parseCsvTrack(fileBuf.toString("utf8"), baseId);
          if (rawAll.length === 0) {
            skippedFiles.push({ file: fileName, reason: "empty" });
          } else {
            const grouped = new Map<string, RawTrackPoint[]>();
            for (const pt of rawAll) {
              const list = grouped.get(pt.boatId);
              if (list) list.push(pt);
              else grouped.set(pt.boatId, [pt]);
            }
            for (const [id, pts] of grouped) {
              rawByBoat.push({ boatId: allocateBoatId(id), fileName, raw: pts });
            }
          }
        } else {
          const raw = parseGpxTrack(fileBuf.toString("utf8"), allocateBoatId(baseId));
          if (raw.length > 0) rawByBoat.push({ boatId: raw[0]!.boatId, fileName, raw });
          else skippedFiles.push({ file: fileName, reason: "empty" });
        }
      } catch (err) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Failed to parse track "${fileName}": ${err instanceof Error ? err.message : String(err)}\n`,
        };
      }
    }

    if (rawByBoat.length === 0) {
      return { exitCode: 2, stdout: "", stderr: "No valid track points found in input files.\n" };
    }

    if (parsed.gunUtc !== null) {
      const gunRes = parseGunUtcOverride(parsed.gunUtc, rawByBoat[0]!.raw[0]!.timestampMs);
      if (gunRes.kind === "invalid") {
        return { exitCode: 2, stdout: "", stderr: `${gunRes.error}\n` };
      }
      if (gunRes.kind === "valid") explicitGunMs = gunRes.ms;
    }

    const geofence = computeCourseWaterGeofence(course);
    const clipWin = inferUploadClipWindow(
      rawByBoat.map((item) => item.raw),
      course,
      geofence,
      explicitGunMs,
    );
    if (!clipWin) {
      return {
        exitCode: 2,
        stdout: "",
        stderr:
          "All track points fell outside the course geofence. Pass --course <marks.json|csv> matching the race area.\n",
      };
    }

    const bounds = { ...geofence, startMs: clipWin.startMs, finishMs: clipWin.finishMs };
    for (const item of rawByBoat) {
      const clipped = clipAndSanitizeTrack(item.raw, bounds, item.boatId);
      if (clipped.points.length > 0) {
        tracks.push(clipped);
      } else {
        skippedFiles.push({
          file: item.fileName,
          reason: "outside water box or race window",
        });
      }
    }
    if (tracks.length === 0) {
      return {
        exitCode: 2,
        stdout: "",
        stderr: "No track points remained inside the race water geofence and ±10 min window.\n",
      };
    }
  }

  if (parsed.gunUtc !== null && isSynthetic) {
    const firstTs = tracks[0]?.points[0]?.timestampMs ?? Date.UTC(2026, 6, 8, 18, 0, 0);
    const gunRes = parseGunUtcOverride(parsed.gunUtc, firstTs);
    if (gunRes.kind === "invalid") {
      return { exitCode: 2, stdout: "", stderr: `${gunRes.error}\n` };
    }
    if (gunRes.kind === "valid") explicitGunMs = gunRes.ms;
  }

  const analysis = evaluateFleetRace(
    tracks,
    course,
    handicaps,
    explicitGunMs !== undefined ? { raceStartMs: explicitGunMs } : undefined,
  );

  let protestPayload: ReturnType<typeof formatProtestPayload> | null = null;
  let protestIndeterminate = false;

  const activePair =
    parsed.protestPair ?? (isSynthetic ? (["GBR 4512", "IRL 1720"] as [string, string]) : null);

  if (activePair) {
    const [insideId, outsideId] = activePair;
    if (!analysis.boatSamplesById[insideId] || !analysis.boatSamplesById[outsideId]) {
      const known = Object.keys(analysis.boatSamplesById).sort().join(", ");
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Unknown boat in --protest "${insideId},${outsideId}". Available boats: ${known}\n`,
      };
    }
    const markId = parsed.protestMarkId ?? course.roundingSequence[0] ?? course.marks[0]!.id;
    if (!course.marks.some((m) => m.id === markId)) {
      const knownMarks = course.marks.map((m) => m.id).join(", ");
      return {
        exitCode: 2,
        stdout: "",
        stderr: `Unknown mark "${markId}". Available marks: ${knownMarks}\n`,
      };
    }

    let evalTsMs: number;
    if (parsed.atSpec !== null) {
      const ts = parseAtSpecMs(parsed.atSpec, analysis);
      if (ts === null) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `Invalid --at value "${parsed.atSpec}": expected UTC ISO-8601 timestamp or elapsed seconds.\n`,
        };
      }
      if (ts < analysis.startMs - 1000 || ts > analysis.endMs + 1000) {
        return {
          exitCode: 2,
          stdout: "",
          stderr: `--at timestamp ${new Date(ts).toISOString()} is outside the analyzed race window (${new Date(analysis.startMs).toISOString()} to ${new Date(analysis.endMs).toISOString()}).\n`,
        };
      }
      evalTsMs = ts;
    } else if (isSynthetic && parsed.protestPair === null && demoIncidentMs !== null) {
      evalTsMs = demoIncidentMs;
    } else {
      evalTsMs = findAutoEncounterTimestampMs(analysis, course, insideId, outsideId, markId);
    }

    const v = evaluateMarkRoomIncident(analysis, course, {
      insideBoatId: insideId,
      outsideBoatId: outsideId,
      markId,
      timestampMs: evalTsMs,
      clockSkewMs: parsed.skewMs,
    });
    protestPayload = formatProtestPayload(v, course);
    if (parsed.protestPair !== null && v.verdict === "indeterminate_within_gps_error") {
      protestIndeterminate = true;
    }
  }

  const trackSummaries = [...tracks]
    .sort((a, b) => a.boatId.localeCompare(b.boatId))
    .map((tr) => {
      const meta = analysis.boatMetaById[tr.boatId]!;
      let maxGapMs = 0;
      for (const g of tr.gapSegments) {
        if (g.durationMs > maxGapMs) maxGapMs = g.durationMs;
      }
      return {
        boatId: tr.boatId,
        boatName: meta.boatName,
        fleetClass: meta.fleetClass,
        scheme: meta.scheme,
        rating: meta.rating,
        hullLengthM: meta.hullLengthM,
        keptPoints: tr.points.length,
        clippedPoints: tr.clippedCount,
        gapCount: tr.gapSegments.length,
        maxGapMs,
        biometricsStripped: tr.biometricsStripped,
      };
    });

  const windShifts = summarizeWindShifts(analysis);
  const payload = {
    schemaVersion: "fleetfold.analyze.v1" as const,
    rule41Notice: RULE_41_NOTICE,
    isSynthetic,
    syntheticNotice: isSynthetic ? "SYNTHETIC DEMO · NOT OFFICIAL CARRICKFERGUS SC RESULTS" : null,
    courseSource,
    course: {
      name: course.name,
      origin: course.origin,
      startLine: course.startLine,
      marks: course.marks,
      roundingSequence: course.roundingSequence,
      chartAttribution: course.chartAttribution,
    },
    race: {
      startMs: analysis.startMs,
      startIso: new Date(analysis.startMs).toISOString(),
      raceStartMs: analysis.raceStartMs,
      raceStartIso: new Date(analysis.raceStartMs).toISOString(),
      raceStartSource: analysis.raceStartSource,
      endMs: analysis.endMs,
      endIso: new Date(analysis.endMs).toISOString(),
      durationS: analysis.durationS,
      boatCount: trackSummaries.length,
      sampleCount: analysis.sampleTimesMs.length,
    },
    tracks: trackSummaries,
    skippedFiles,
    standings: {
      py: analysis.finishStandingsByScheme.py,
      tcc: analysis.finishStandingsByScheme.tcc,
      byMarkSequence: analysis.standingsBySchemeBySeq,
    },
    roundings: analysis.roundingsBySeq,
    windShifts,
    protest: protestPayload,
  };

  const stdout = parsed.json
    ? `${JSON.stringify(payload, null, 2)}\n`
    : formatTextSummary({
        isSynthetic,
        syntheticNotice: payload.syntheticNotice,
        course,
        race: payload.race,
        standings: payload.standings,
        windShifts,
        protest: protestPayload,
        skippedFiles,
      });

  const stderr =
    skippedFiles.length > 0
      ? `Warning: skipped ${skippedFiles.length} track file(s): ${skippedFiles.map((s) => `${s.file} (${s.reason})`).join(", ")}\n`
      : "";

  return {
    exitCode: protestIndeterminate ? 3 : 0,
    stdout,
    stderr,
  };
}
