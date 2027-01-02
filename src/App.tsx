import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { FleetWebGPUStage } from "./components/FleetWebGPUStage";
import { CARRICKFERGUS_COURSE, generateSyntheticFleet } from "./data/carrickfergusDemo";
import { parseCourseText } from "./lib/courseParser";
import {
  computeCourseWaterGeofence,
  evaluateFleetRace,
  evaluateMarkRoomIncident,
  type HandicapEntry,
  inferUploadClipWindow,
  parseGunUtcOverride,
  parseHandicapCsv,
  type SailingCourse,
} from "./lib/sailingEngine";
import {
  clipAndSanitizeTrack,
  parseCsvTrack,
  parseFitTrack,
  parseGpxTrack,
  type SanitizedTrack,
} from "./lib/trackParsers";
import { lightTheme, tokens } from "./styles/tokens.stylex";

type AppMode = "replay" | "bartv" | "protest";

const s = stylex.create({
  page: {
    minHeight: "100vh",
    backgroundColor: tokens.bgCanvas,
    color: tokens.textPrimary,
    padding: "16px 20px 48px",
  },
  shell: {
    maxWidth: "1480px",
    margin: "0 auto",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
  },
  header: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "space-between",
    alignItems: "center",
    gap: "12px",
    paddingBottom: "10px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.borderSubtle,
  },
  title: {
    margin: 0,
    fontSize: "20px",
    fontWeight: 700,
    letterSpacing: "0.02em",
  },
  meta: {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    color: tokens.textMuted,
    fontVariantNumeric: "tabular-nums",
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "8px",
  },
  btn: {
    minHeight: "30px",
    padding: "6px 12px",
    borderRadius: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.borderStrong,
    backgroundColor: tokens.bgSurface,
    color: tokens.textPrimary,
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    cursor: "pointer",
  },
  btnActive: {
    backgroundColor: tokens.accentSea,
    borderColor: tokens.accentSea,
    color: tokens.accentInk,
    fontWeight: 700,
  },
  badge: {
    display: "inline-block",
    padding: "3px 8px",
    borderRadius: "4px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.borderStrong,
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    letterSpacing: "0.04em",
  },
  badgeWarn: {
    borderColor: tokens.accentAmber,
    color: tokens.accentAmber,
  },
  badgePort: {
    borderColor: tokens.accentPort,
    color: tokens.accentPort,
  },
  badgeOk: {
    borderColor: tokens.accentStbd,
    color: tokens.accentStbd,
  },
  inlineError: {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    color: tokens.accentPort,
  },
  inputError: {
    borderColor: tokens.accentPort,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.55fr) minmax(0, 1fr)",
    gap: "14px",
    "@media (max-width: 1000px)": {
      gridTemplateColumns: "1fr",
    },
  },
  panel: {
    backgroundColor: tokens.bgSurface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.borderSubtle,
    borderRadius: "12px",
    padding: "14px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  panelTitle: {
    margin: 0,
    fontFamily: "var(--font-mono)",
    fontSize: "11px",
    textTransform: "uppercase",
    letterSpacing: "0.08em",
    color: tokens.textMuted,
  },
  tableWrap: {
    width: "100%",
    maxHeight: "clamp(380px, calc(100vh - 290px), 480px)",
    overflow: "auto",
  },
  tableWrapTv: {
    maxHeight: "62vh",
  },
  fileInput: {
    maxWidth: "165px",
    fontSize: "11px",
    color: tokens.textMuted,
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    fontVariantNumeric: "tabular-nums",
  },
  th: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.bgSurface,
    textAlign: "left",
    padding: "6px 4px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.borderSubtle,
    color: tokens.textMuted,
  },
  td: {
    padding: "6px 4px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.borderSubtle,
  },
  tvStandings: {
    fontSize: "16px",
    fontFamily: "var(--font-mono)",
  },
});

export function App() {
  const initial24 = generateSyntheticFleet(24);
  const [mode, setMode] = createSignal<AppMode>("replay");
  const [isLight, setIsLight] = createSignal(false);
  const [fleetSize, setFleetSize] = createSignal<24 | 60>(24);
  const [course, setCourse] = createSignal<SailingCourse>(CARRICKFERGUS_COURSE);
  const [tracks, setTracks] = createSignal<SanitizedTrack[]>(initial24.tracks);
  const [handicaps, setHandicaps] = createSignal<HandicapEntry[]>(initial24.handicaps);
  const [handicapsAreSynthetic, setHandicapsAreSynthetic] = createSignal(true);
  const [isSynthetic, setIsSynthetic] = createSignal(true);
  const [sampleIndex, setSampleIndex] = createSignal(408);
  const [markSeqIdx, setMarkSeqIdx] = createSignal(0);
  const [activeScheme, setActiveScheme] = createSignal<"py" | "tcc">("py");
  const [showGpsRings, setShowGpsRings] = createSignal(true);
  const [insideBoatId, setInsideBoatId] = createSignal("GBR 4512");
  const [outsideBoatId, setOutsideBoatId] = createSignal("IRL 1720");
  const [protestMarkId, setProtestMarkId] = createSignal("W");
  const [clockSkewMs, setClockSkewMs] = createSignal(0);
  const [incidentTsMs, setIncidentTsMs] = createSignal(initial24.incidentTimestampMs);
  const [statusNote, setStatusNote] = createSignal<string | null>(null);
  const [playing, setPlaying] = createSignal(false);
  const [gunOverrideText, setGunOverrideText] = createSignal("");

  const waterGeofence = createMemo(() => computeCourseWaterGeofence(course()));

  const gunBaseDateMs = createMemo(
    () => tracks()[0]?.points[0]?.timestampMs ?? Date.UTC(2026, 6, 8, 18, 0, 0),
  );

  const gunOverrideResult = createMemo(() =>
    parseGunUtcOverride(gunOverrideText(), gunBaseDateMs()),
  );

  const gunOverrideError = createMemo(() => {
    const res = gunOverrideResult();
    return res.kind === "invalid" ? res.error : null;
  });

  const analysis = createMemo(() => {
    const curTracks = tracks();
    const gunRes = gunOverrideResult();
    const gunMs = !isSynthetic() && gunRes.kind === "valid" ? gunRes.ms : undefined;
    return evaluateFleetRace(
      curTracks,
      course(),
      handicaps(),
      gunMs !== undefined ? { raceStartMs: gunMs } : undefined,
    );
  });
  const boatIds = createMemo(() => Object.keys(analysis().boatSamplesById).sort());
  const activeWind = createMemo(() => {
    const ws = analysis().windShifts;
    const winIdx = Math.min(ws.length - 1, Math.floor(sampleIndex() / 60));
    return ws[winIdx] ?? null;
  });
  const verdict = createMemo(() => {
    const a = analysis();
    if (!a.sampleTimesMs.length) return null;
    const clampedIdx = Math.max(0, Math.min(a.sampleTimesMs.length - 1, sampleIndex()));
    const activeTsMs = a.sampleTimesMs[clampedIdx] ?? incidentTsMs();
    return evaluateMarkRoomIncident(a, course(), {
      insideBoatId: insideBoatId(),
      outsideBoatId: outsideBoatId(),
      markId: protestMarkId(),
      timestampMs: activeTsMs,
      clockSkewMs: clockSkewMs(),
    });
  });

  const loadSynthetic = (count: 24 | 60) => {
    const fix = generateSyntheticFleet(count);
    setFleetSize(count);
    setCourse(CARRICKFERGUS_COURSE);
    setTracks(fix.tracks);
    setHandicaps(fix.handicaps);
    setHandicapsAreSynthetic(true);
    setIsSynthetic(true);
    setMarkSeqIdx(0);
    setIncidentTsMs(fix.incidentTimestampMs);
    setInsideBoatId("GBR 4512");
    setOutsideBoatId("IRL 1720");
    setProtestMarkId("W");
    setSampleIndex(408);
    setStatusNote(`Loaded ${count}-boat Carrickfergus synthetic fleet.`);
  };

  const handleCourseFile = async (ev: Event) => {
    const input = ev.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      const hint = file.name.toLowerCase().endsWith(".json")
        ? "json"
        : file.name.toLowerCase().endsWith(".csv")
          ? "csv"
          : undefined;
      const parsed = parseCourseText(await file.text(), hint);
      const hadTracks = tracks().length > 0;
      setCourse(parsed);
      setMarkSeqIdx(0);
      setProtestMarkId(parsed.roundingSequence[0] ?? parsed.marks[0]!.id);
      if (hadTracks) {
        setTracks([]);
        setIsSynthetic(false);
        setSampleIndex(0);
        setPlaying(false);
        if (handicapsAreSynthetic()) {
          setHandicaps([]);
          setHandicapsAreSynthetic(false);
        }
      }
      setStatusNote(
        `Loaded custom course "${parsed.name}" (${parsed.marks.length} marks, sequence ${parsed.roundingSequence.join("→")}).${hadTracks ? " Cleared previous tracks — please upload GPX/FIT/CSV tracks for this course." : ""}`,
      );
    } catch (err) {
      setStatusNote(`Course import failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      input.value = "";
    }
  };

  const handleTrackFiles = async (ev: Event) => {
    const input = ev.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length === 0) return;
    const parsed: {
      boatId: string;
      fileName: string;
      raw: ReturnType<typeof parseGpxTrack>;
    }[] = [];
    const skipped: string[] = [];
    const usedIds = new Map<string, number>();
    const allocateBoatId = (rawId: string) => {
      const count = (usedIds.get(rawId) ?? 0) + 1;
      usedIds.set(rawId, count);
      return count === 1 ? rawId : `${rawId}#${count}`;
    };
    for (const file of files) {
      const baseId = file.name.replace(/\.(gpx|fit|csv)$/i, "").toUpperCase();
      try {
        const lower = file.name.toLowerCase();
        if (lower.endsWith(".csv")) {
          const rawAll = parseCsvTrack(await file.text(), baseId);
          if (rawAll.length === 0) {
            skipped.push(`${file.name} (empty)`);
            continue;
          }
          const byBoat = new Map<string, ReturnType<typeof parseGpxTrack>>();
          for (const pt of rawAll) {
            const list = byBoat.get(pt.boatId);
            if (list) list.push(pt);
            else byBoat.set(pt.boatId, [pt]);
          }
          for (const [id, pts] of byBoat) {
            parsed.push({ boatId: allocateBoatId(id), fileName: file.name, raw: pts });
          }
        } else {
          const boatId = allocateBoatId(baseId);
          const raw = lower.endsWith(".fit")
            ? parseFitTrack(await file.arrayBuffer(), boatId)
            : parseGpxTrack(await file.text(), boatId);
          if (raw.length === 0) {
            skipped.push(`${file.name} (empty)`);
            continue;
          }
          parsed.push({ boatId, fileName: file.name, raw });
        }
      } catch {
        skipped.push(`${file.name} (unreadable)`);
      }
    }
    input.value = "";

    const curCourse = course();
    const curGeofence = waterGeofence();
    let sampleBaseMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    if (parsed.length > 0 && parsed[0]!.raw.length > 0) {
      sampleBaseMs = parsed[0]!.raw[0]!.timestampMs;
    }
    const gunRes = parseGunUtcOverride(gunOverrideText(), sampleBaseMs);
    const explicitGunMs = gunRes.kind === "valid" ? gunRes.ms : undefined;
    const clipWin = inferUploadClipWindow(
      parsed.map((item) => item.raw),
      curCourse,
      curGeofence,
      explicitGunMs,
    );
    const loaded: SanitizedTrack[] = [];
    if (clipWin !== null) {
      const windowBounds = {
        ...curGeofence,
        startMs: clipWin.startMs,
        finishMs: clipWin.finishMs,
      };
      for (const item of parsed) {
        const clipped = clipAndSanitizeTrack(item.raw, windowBounds, item.boatId);
        if (clipped.points.length === 0) {
          skipped.push(`${item.fileName} (outside water box or race window)`);
          continue;
        }
        loaded.push(clipped);
      }
    } else {
      for (const item of parsed) {
        skipped.push(`${item.fileName} (outside water box)`);
      }
    }

    if (loaded.length > 0) {
      const sortedIds = loaded.map((t) => t.boatId).sort();
      let firstStart = Number.POSITIVE_INFINITY;
      for (const t of loaded) {
        const ts = t.points[0]!.timestampMs;
        if (ts < firstStart) firstStart = ts;
      }
      if (handicapsAreSynthetic()) {
        setHandicaps([]);
        setHandicapsAreSynthetic(false);
      }
      setTracks(loaded);
      setIsSynthetic(false);
      setSampleIndex(0);
      setIncidentTsMs(firstStart);
      setInsideBoatId(sortedIds[0]!);
      setOutsideBoatId(sortedIds[1] ?? sortedIds[0]!);
      const gunLbl =
        clipWin?.source === "explicit"
          ? "operator gun"
          : clipWin?.source === "crossing_estimate"
            ? "estimated line crossing"
            : "first-fix fallback";
      setStatusNote(
        `Imported ${loaded.length} track(s) (${gunLbl}); biometrics stripped and clipped to water box / ±10 min window.${skipped.length > 0 ? ` Skipped: ${skipped.join(", ")}.` : ""}`,
      );
    } else {
      setStatusNote(
        skipped.length > 0
          ? `No tracks imported. Skipped: ${skipped.join(", ")}.`
          : "No valid tracks found.",
      );
    }
  };

  const handleHandicapFile = async (ev: Event) => {
    const file = (ev.currentTarget as HTMLInputElement).files?.[0];
    if (!file) return;
    const parsed = parseHandicapCsv(await file.text());
    if (parsed.length === 0) {
      setStatusNote("No valid handicap rows found in CSV.");
      return;
    }
    setHandicaps(parsed);
    setHandicapsAreSynthetic(false);
    setStatusNote(`Loaded ${parsed.length} club handicap entries from ${file.name}.`);
  };

  createEffect(
    () => mode() === "bartv" || playing(),
    (active) => {
      if (!active) return;
      const id = setInterval(() => {
        const maxIdx = Math.max(0, analysis().sampleTimesMs.length - 1);
        if (maxIdx === 0) {
          if (mode() !== "bartv") setPlaying(false);
          return;
        }
        if (mode() === "bartv") {
          setSampleIndex((prev) => (prev >= maxIdx ? 0 : Math.min(maxIdx, prev + 3)));
        } else {
          setSampleIndex((prev) => {
            const next = Math.min(maxIdx, prev + 3);
            if (next >= maxIdx) setPlaying(false);
            return next;
          });
        }
      }, 200);
      return () => clearInterval(id);
    },
  );

  const toggleTheme = () => {
    const next = !isLight();
    setIsLight(next);
    document.documentElement.dataset.theme = next ? "light" : "dark";
  };

  const activeStandings = () => {
    const bySeq = analysis().standingsBySchemeBySeq[activeScheme()];
    const seq = bySeq[markSeqIdx()];
    return seq && seq.length > 0 ? seq : analysis().finishStandingsByScheme[activeScheme()];
  };

  return (
    <div {...stylex.attrs(s.page, isLight() && lightTheme)}>
      <div {...stylex.attrs(s.shell)}>
        <header {...stylex.attrs(s.header)}>
          <div>
            <h1 {...stylex.attrs(s.title)}>FleetFold · 3D Sailing Fleet Replay</h1>
            <div {...stylex.attrs(s.meta)}>
              {isSynthetic()
                ? `${course().name} · ${course().chartAttribution}`
                : `Uploaded Fleet · ${course().name} · ${course().chartAttribution}`}
            </div>
          </div>

          <div {...stylex.attrs(s.row)}>
            <span {...stylex.attrs(s.badge, s.badgeWarn)}>
              {isSynthetic()
                ? "SYNTHETIC DEMO · NOT OFFICIAL CARRICKFERGUS SC RESULTS"
                : "USER GPX/FIT/CSV TRACKS · BIOMETRICS STRIPPED"}
            </span>
            <span {...stylex.attrs(s.badge, s.badgePort)}>
              WORLD SAILING RRS RULE 41 · POST-RACE ASHORE ONLY
            </span>
          </div>

          <div {...stylex.attrs(s.row)}>
            <button
              id="mode-replay"
              type="button"
              aria-pressed={mode() === "replay" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "replay" && s.btnActive)}
              onClick={() => setMode("replay")}
            >
              Replay
            </button>
            <button
              id="mode-bartv"
              type="button"
              aria-pressed={mode() === "bartv" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "bartv" && s.btnActive)}
              onClick={() => setMode("bartv")}
            >
              Bar-TV (1080p)
            </button>
            <button
              id="mode-protest"
              type="button"
              aria-pressed={mode() === "protest" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "protest" && s.btnActive)}
              onClick={() => {
                setMode("protest");
                if (isSynthetic()) {
                  const maxIdx = Math.max(0, analysis().sampleTimesMs.length - 1);
                  const idx = Math.round((incidentTsMs() - analysis().startMs) / 1000);
                  setSampleIndex(Math.max(0, Math.min(maxIdx, idx)));
                }
              }}
            >
              Protest Room
            </button>
            <button id="theme-toggle" type="button" {...stylex.attrs(s.btn)} onClick={toggleTheme}>
              {isLight() ? "Dark" : "Light"}
            </button>
          </div>
        </header>

        <Show when={mode() === "replay"}>
          <div {...stylex.attrs(s.row)}>
            <button
              id="fleet-24-btn"
              type="button"
              aria-pressed={fleetSize() === 24 && isSynthetic() ? "true" : "false"}
              {...stylex.attrs(s.btn, fleetSize() === 24 && isSynthetic() && s.btnActive)}
              onClick={() => loadSynthetic(24)}
            >
              24-Boat Demo
            </button>
            <button
              id="fleet-60-btn"
              type="button"
              aria-pressed={fleetSize() === 60 && isSynthetic() ? "true" : "false"}
              {...stylex.attrs(s.btn, fleetSize() === 60 && isSynthetic() && s.btnActive)}
              onClick={() => loadSynthetic(60)}
            >
              60-Boat Stress Demo
            </button>
            <button
              id="play-toggle"
              type="button"
              {...stylex.attrs(s.btn)}
              onClick={() => {
                if (!playing()) {
                  const maxIdx = Math.max(0, analysis().sampleTimesMs.length - 1);
                  if (sampleIndex() >= maxIdx) setSampleIndex(0);
                }
                setPlaying((p) => !p);
              }}
            >
              {playing() ? "Pause" : "Play 15x"}
            </button>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>GPX/FIT/CSV</span>
              <input
                id="track-upload"
                type="file"
                multiple
                accept=".gpx,.fit,.csv"
                {...stylex.attrs(s.fileInput)}
                onChange={(ev) => void handleTrackFiles(ev)}
              />
            </label>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>Course JSON/CSV</span>
              <input
                id="course-upload"
                type="file"
                accept=".json,.csv,application/json,text/csv"
                {...stylex.attrs(s.fileInput)}
                onChange={(ev) => void handleCourseFile(ev)}
              />
            </label>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>Handicaps CSV</span>
              <input
                id="handicap-upload"
                type="file"
                accept=".csv,text/csv"
                {...stylex.attrs(s.fileInput)}
                onChange={(ev) => void handleHandicapFile(ev)}
              />
            </label>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>Gun UTC</span>
              <input
                id="race-gun-input"
                type="text"
                placeholder="HH:MM:SS"
                aria-label="Optional race gun UTC time"
                aria-invalid={gunOverrideError() ? "true" : "false"}
                aria-describedby={gunOverrideError() ? "race-gun-error" : undefined}
                value={gunOverrideText()}
                {...stylex.attrs(s.btn, Boolean(gunOverrideError()) && s.inputError)}
                onInput={(ev) => setGunOverrideText(ev.currentTarget.value)}
              />
            </label>
          </div>
          <Show when={gunOverrideError()}>
            {(err) => (
              <div id="race-gun-error" role="alert" {...stylex.attrs(s.inlineError)}>
                {err()}
              </div>
            )}
          </Show>
        </Show>

        <Show when={statusNote()}>
          {(note) => (
            <div role="status" {...stylex.attrs(s.meta)}>
              {note()}
            </div>
          )}
        </Show>

        <Show when={mode() === "protest"}>
          <div {...stylex.attrs(s.panel)}>
            <div {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.badge, s.badgePort)}>
                POST-RACE ADVISORY ONLY · NOT OFFICIAL RACE COMMITTEE EVIDENCE
              </span>
              <label {...stylex.attrs(s.row)}>
                <span {...stylex.attrs(s.meta)}>Mark</span>
                <select
                  id="protest-mark"
                  {...stylex.attrs(s.btn)}
                  value={protestMarkId()}
                  onChange={(ev) => setProtestMarkId(ev.currentTarget.value)}
                >
                  <For each={course().marks}>
                    {(mk) => (
                      <option value={mk.id}>
                        {mk.id} · {mk.label}
                      </option>
                    )}
                  </For>
                </select>
              </label>
              <label {...stylex.attrs(s.row)}>
                <span {...stylex.attrs(s.meta)}>Inside Boat</span>
                <select
                  id="protest-inside"
                  {...stylex.attrs(s.btn)}
                  value={insideBoatId()}
                  onChange={(ev) => setInsideBoatId(ev.currentTarget.value)}
                >
                  <For each={boatIds()}>{(id) => <option value={id}>{id}</option>}</For>
                </select>
              </label>
              <label {...stylex.attrs(s.row)}>
                <span {...stylex.attrs(s.meta)}>Outside Boat</span>
                <select
                  id="protest-outside"
                  {...stylex.attrs(s.btn)}
                  value={outsideBoatId()}
                  onChange={(ev) => setOutsideBoatId(ev.currentTarget.value)}
                >
                  <For each={boatIds()}>{(id) => <option value={id}>{id}</option>}</For>
                </select>
              </label>
              <label {...stylex.attrs(s.row)}>
                <input
                  id="gps-rings-toggle"
                  type="checkbox"
                  checked={showGpsRings()}
                  onChange={(ev) => setShowGpsRings(ev.currentTarget.checked)}
                />
                <span {...stylex.attrs(s.meta)}>3.5–5.0m GPS uncertainty rings</span>
              </label>
            </div>
            <label {...stylex.attrs(s.meta)}>
              Cross-watch clock skew: {clockSkewMs()} ms
              <input
                id="clock-skew-slider"
                type="range"
                min={-1500}
                max={1500}
                step={100}
                value={clockSkewMs()}
                onInput={(ev) => setClockSkewMs(Number.parseInt(ev.currentTarget.value, 10))}
              />
            </label>
            <Show when={verdict()}>
              {(v) => (
                <div {...stylex.attrs(s.row)}>
                  <span
                    {...stylex.attrs(
                      s.badge,
                      v().verdict === "indeterminate_within_gps_error"
                        ? s.badgeWarn
                        : v().verdict === "outside_zone"
                          ? s.badge
                          : s.badgeOk,
                    )}
                  >
                    {v().verdict === "indeterminate_within_gps_error"
                      ? "INDETERMINATE (WITHIN GPS ERROR)"
                      : v().verdict === "outside_zone"
                        ? "OUTSIDE ZONE"
                        : v().verdict === "clear_ahead"
                          ? "CLEAR AHEAD"
                          : v().verdict === "overlap_established"
                            ? "OVERLAP ESTABLISHED"
                            : "CLEAR ASTERN"}
                  </span>
                  <span {...stylex.attrs(s.meta)}>
                    Mark {v().markId} · Zone {v().zoneRadiusM.toFixed(1)}m
                    {v().nearerBoatId ? ` (3× ${v().nearerBoatId})` : ""} ·{" "}
                    {v().firstToZoneBoatId
                      ? `First to zone: ${v().firstToZoneBoatId}`
                      : v().firstToZoneStatus === "outside_zone"
                        ? "First to zone: outside zone"
                        : v().firstToZoneStatus === "not_observed"
                          ? "First to zone: not observed (entered before track start)"
                          : "First to zone: within GPS error"}
                    {v().rule18Basis !== "none" ? ` · RRS ${v().rule18Basis}` : ""}
                    {v().markRoomEntitledBoatId
                      ? ` · Mark-room: ${v().markRoomEntitledBoatId}`
                      : ""}{" "}
                    · Separation {v().separationM.toFixed(1)}m · Combined GPS error ±
                    {v().combinedErrorM.toFixed(1)}m
                    {v().advisoryNote ? ` · ${v().advisoryNote}` : ""}
                  </span>
                </div>
              )}
            </Show>
          </div>
        </Show>

        <div {...stylex.attrs(s.grid)}>
          <div {...stylex.attrs(s.panel)}>
            <FleetWebGPUStage
              course={course()}
              analysis={analysis()}
              sampleIndex={sampleIndex()}
              mode={mode()}
              isLightTheme={isLight()}
              showGpsRings={showGpsRings()}
              verdict={verdict()}
            />
            <label {...stylex.attrs(s.meta)}>
              Race clock:{" "}
              {(() => {
                const curTs =
                  analysis().sampleTimesMs[
                    Math.max(0, Math.min(analysis().sampleTimesMs.length - 1, sampleIndex()))
                  ] ?? analysis().raceStartMs;
                const relS = Math.round((curTs - analysis().raceStartMs) / 1000);
                const sign = relS < 0 ? "-" : "";
                const absS = Math.abs(relS);
                return `${sign}${Math.floor(absS / 60)}m${String(absS % 60).padStart(2, "0")}s`;
              })()}{" "}
              (
              {analysis().raceStartSource === "explicit"
                ? "gun set"
                : analysis().raceStartSource === "crossing_estimate"
                  ? "gun est."
                  : "first fix"}
              ) ·{" "}
              {activeWind()?.status === "ok"
                ? `Inferred wind ${activeWind()!.inferredTwdDeg}° (${activeWind()!.shiftFromStartDeg! >= 0 ? "+" : ""}${activeWind()!.shiftFromStartDeg}° shift, ${activeWind()!.portCount}P/${activeWind()!.starboardCount}S)`
                : "Wind shift: insufficient upwind tacks"}
              <input
                id="race-scrubber"
                type="range"
                min={0}
                max={Math.max(0, analysis().sampleTimesMs.length - 1)}
                step={1}
                value={sampleIndex()}
                onInput={(ev) => setSampleIndex(Number.parseInt(ev.currentTarget.value, 10))}
              />
            </label>
          </div>

          <aside {...stylex.attrs(s.panel)}>
            <h2 {...stylex.attrs(s.panelTitle)}>
              Corrected Club Standings ({activeScheme() === "py" ? "Dinghy PY" : "Cruiser BLYC TCC"}
              )
            </h2>
            <div {...stylex.attrs(s.row)}>
              <button
                id="scheme-py"
                type="button"
                aria-pressed={activeScheme() === "py" ? "true" : "false"}
                {...stylex.attrs(s.btn, activeScheme() === "py" && s.btnActive)}
                onClick={() => setActiveScheme("py")}
              >
                Dinghy PY
              </button>
              <button
                id="scheme-tcc"
                type="button"
                aria-pressed={activeScheme() === "tcc" ? "true" : "false"}
                {...stylex.attrs(s.btn, activeScheme() === "tcc" && s.btnActive)}
                onClick={() => setActiveScheme("tcc")}
              >
                Cruiser BLYC TCC
              </button>
            </div>
            <div {...stylex.attrs(s.row)}>
              <For each={course().roundingSequence}>
                {(mk, idx) => (
                  <button
                    type="button"
                    aria-pressed={markSeqIdx() === idx() ? "true" : "false"}
                    {...stylex.attrs(s.btn, markSeqIdx() === idx() && s.btnActive)}
                    onClick={() => setMarkSeqIdx(idx())}
                  >
                    {idx() === course().roundingSequence.length - 1
                      ? "Finish"
                      : `${mk}${idx() + 1}`}
                  </button>
                )}
              </For>
            </div>
            <div {...stylex.attrs(s.tableWrap, mode() === "bartv" && s.tableWrapTv)}>
              <table {...stylex.attrs(s.table, mode() === "bartv" && s.tvStandings)}>
                <thead>
                  <tr>
                    <th {...stylex.attrs(s.th)}>Pos</th>
                    <th {...stylex.attrs(s.th)}>Sail</th>
                    <th {...stylex.attrs(s.th)}>Class</th>
                    <th {...stylex.attrs(s.th)}>Corrected</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={activeStandings().slice(0, mode() === "bartv" ? 12 : 60)}>
                    {(row) => (
                      <tr>
                        <td {...stylex.attrs(s.td)}>P{row.position}</td>
                        <td {...stylex.attrs(s.td)}>{row.boatId}</td>
                        <td {...stylex.attrs(s.td)}>
                          {row.fleetClass} ({row.scheme.toUpperCase()} {row.rating})
                        </td>
                        <td {...stylex.attrs(s.td)}>
                          {row.correctedS.toFixed(1)}s (±
                          {row.fixUncertaintyS.toFixed(1)}s)
                        </td>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
}
