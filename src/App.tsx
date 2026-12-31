import * as stylex from "@stylexjs/stylex";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { FleetWebGPUStage } from "./components/FleetWebGPUStage";
import {
  CARRICKFERGUS_COURSE,
  generateSyntheticFleet,
} from "./data/carrickfergusDemo";
import { exportVerticalRecap } from "./lib/recapExport";
import {
  computeCourseWaterGeofence,
  evaluateFleetRace,
  evaluateMarkRoomIncident,
  type HandicapEntry,
  inferUploadClipWindow,
  parseHandicapCsv,
} from "./lib/sailingEngine";
import {
  clipAndSanitizeTrack,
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
  const [tracks, setTracks] = createSignal<SanitizedTrack[]>(initial24.tracks);
  const [handicaps, setHandicaps] = createSignal<HandicapEntry[]>(
    initial24.handicaps,
  );
  const [isSynthetic, setIsSynthetic] = createSignal(true);
  const [sampleIndex, setSampleIndex] = createSignal(408);
  const [markSeqIdx, setMarkSeqIdx] = createSignal(0);
  const [activeScheme, setActiveScheme] = createSignal<"py" | "tcc">("py");
  const [showGpsRings, setShowGpsRings] = createSignal(true);
  const [insideBoatId, setInsideBoatId] = createSignal("GBR 4512");
  const [outsideBoatId, setOutsideBoatId] = createSignal("IRL 1720");
  const [clockSkewMs, setClockSkewMs] = createSignal(0);
  const [incidentTsMs, setIncidentTsMs] = createSignal(
    initial24.incidentTimestampMs,
  );
  const [statusNote, setStatusNote] = createSignal<string | null>(null);
  const [playing, setPlaying] = createSignal(false);
  const [recapDurationS, setRecapDurationS] = createSignal<45 | 10>(45);
  const [exportingRecap, setExportingRecap] = createSignal(false);
  const [gunOverrideText, setGunOverrideText] = createSignal("");

  let glCanvas: HTMLCanvasElement | null = null;
  let hudCanvas: HTMLCanvasElement | null = null;
  let renderFrameNow: (() => void) | null = null;

  const WATER_GEOFENCE = computeCourseWaterGeofence(CARRICKFERGUS_COURSE);

  const parseGunOverrideMs = (baseDateMs: number): number | undefined => {
    const raw = gunOverrideText().trim();
    if (!raw) return undefined;
    const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
    if (!m) return undefined;
    const d = new Date(baseDateMs);
    const ms = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      Number.parseInt(m[1]!, 10),
      Number.parseInt(m[2]!, 10),
      m[3] ? Number.parseInt(m[3], 10) : 0,
    );
    return Number.isFinite(ms) ? ms : undefined;
  };

  const analysis = createMemo(() => {
    const curTracks = tracks();
    const firstTs =
      curTracks[0]?.points[0]?.timestampMs ?? Date.UTC(2026, 6, 8, 18, 0, 0);
    const gunMs = isSynthetic() ? undefined : parseGunOverrideMs(firstTs);
    return evaluateFleetRace(
      curTracks,
      CARRICKFERGUS_COURSE,
      handicaps(),
      gunMs !== undefined ? { raceStartMs: gunMs } : undefined,
    );
  });
  const boatIds = createMemo(() =>
    Object.keys(analysis().boatSamplesById).sort(),
  );
  const activeWind = createMemo(() => {
    const ws = analysis().windShifts;
    const winIdx = Math.min(ws.length - 1, Math.floor(sampleIndex() / 60));
    return ws[winIdx] ?? null;
  });
  const verdict = createMemo(() => {
    const a = analysis();
    if (!a.sampleTimesMs.length) return null;
    const clampedIdx = Math.max(
      0,
      Math.min(a.sampleTimesMs.length - 1, sampleIndex()),
    );
    const activeTsMs = a.sampleTimesMs[clampedIdx] ?? incidentTsMs();
    const meta = a.boatMetaById[insideBoatId()];
    return evaluateMarkRoomIncident(a, CARRICKFERGUS_COURSE, {
      insideBoatId: insideBoatId(),
      outsideBoatId: outsideBoatId(),
      markId: "W",
      timestampMs: activeTsMs,
      hullLengthM: meta?.hullLengthM ?? 6.0,
      clockSkewMs: clockSkewMs(),
    });
  });

  const loadSynthetic = (count: 24 | 60) => {
    const fix = generateSyntheticFleet(count);
    setFleetSize(count);
    setTracks(fix.tracks);
    setHandicaps(fix.handicaps);
    setIsSynthetic(true);
    setIncidentTsMs(fix.incidentTimestampMs);
    setInsideBoatId("GBR 4512");
    setOutsideBoatId("IRL 1720");
    setSampleIndex(408);
    setStatusNote(`Loaded ${count}-boat Carrickfergus synthetic fleet.`);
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
    for (const file of files) {
      const baseId = file.name.replace(/\.(gpx|fit)$/i, "").toUpperCase();
      const count = (usedIds.get(baseId) ?? 0) + 1;
      usedIds.set(baseId, count);
      const boatId = count === 1 ? baseId : `${baseId}#${count}`;
      try {
        const raw = file.name.toLowerCase().endsWith(".fit")
          ? parseFitTrack(await file.arrayBuffer(), boatId)
          : parseGpxTrack(await file.text(), boatId);
        if (raw.length === 0) {
          skipped.push(`${file.name} (empty)`);
          continue;
        }
        parsed.push({ boatId, fileName: file.name, raw });
      } catch {
        skipped.push(`${file.name} (unreadable)`);
      }
    }
    input.value = "";

    let sampleBaseMs = Date.UTC(2026, 6, 8, 18, 0, 0);
    if (parsed.length > 0 && parsed[0]!.raw.length > 0) {
      sampleBaseMs = parsed[0]!.raw[0]!.timestampMs;
    }
    const explicitGunMs = parseGunOverrideMs(sampleBaseMs);
    const clipWin = inferUploadClipWindow(
      parsed.map((item) => item.raw),
      CARRICKFERGUS_COURSE,
      WATER_GEOFENCE,
      explicitGunMs,
    );
    const loaded: SanitizedTrack[] = [];
    if (clipWin !== null) {
      const windowBounds = {
        ...WATER_GEOFENCE,
        startMs: clipWin.startMs,
        finishMs: clipWin.finishMs,
      };
      for (const item of parsed) {
        const clipped = clipAndSanitizeTrack(
          item.raw,
          windowBounds,
          item.boatId,
        );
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
    setStatusNote(
      `Loaded ${parsed.length} club handicap entries from ${file.name}.`,
    );
  };

  const handleExportRecap = async () => {
    if (exportingRecap()) return;
    if (!glCanvas) {
      setStatusNote("3D stage canvas is not ready yet.");
      return;
    }
    const durationS = recapDurationS();
    setPlaying(false);
    setExportingRecap(true);
    setStatusNote(`Recording ${durationS}s 9:16 highlight clip...`);
    try {
      const res = await exportVerticalRecap({
        sourceCanvas: glCanvas,
        hudCanvas,
        analysis: analysis(),
        courseName: isSynthetic()
          ? CARRICKFERGUS_COURSE.name
          : "Uploaded Fleet · Belfast Lough Marks",
        activeScheme: activeScheme(),
        isSynthetic: isSynthetic(),
        onSeekSample: setSampleIndex,
        onRenderFrame: renderFrameNow,
        durationMs: durationS * 1000,
      });
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `fleetfold-recap.${res.extension}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setStatusNote(
        `Exported ${res.durationS}s vertical recap (${res.mimeType}).`,
      );
    } catch (err) {
      setStatusNote(err instanceof Error ? err.message : String(err));
    } finally {
      setExportingRecap(false);
    }
  };

  createEffect(
    () => (mode() === "bartv" || playing()) && !exportingRecap(),
    (active) => {
      if (!active) return;
      const id = setInterval(() => {
        const maxIdx = Math.max(1, analysis().sampleTimesMs.length - 1);
        setSampleIndex((prev) => (prev + 3) % maxIdx);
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
    return seq && seq.length > 0
      ? seq
      : analysis().finishStandingsByScheme[activeScheme()];
  };

  return (
    <div {...stylex.attrs(s.page, isLight() && lightTheme)}>
      <div {...stylex.attrs(s.shell)}>
        <header {...stylex.attrs(s.header)}>
          <div>
            <h1 {...stylex.attrs(s.title)}>
              FleetFold · 3D Sailing Fleet Replay
            </h1>
            <div {...stylex.attrs(s.meta)}>
              {isSynthetic()
                ? `${CARRICKFERGUS_COURSE.name} · ${CARRICKFERGUS_COURSE.chartAttribution}`
                : `Uploaded Fleet · Belfast Lough Marks · ${CARRICKFERGUS_COURSE.chartAttribution}`}
            </div>
          </div>

          <div {...stylex.attrs(s.row)}>
            <span {...stylex.attrs(s.badge, s.badgeWarn)}>
              {isSynthetic()
                ? "SYNTHETIC DEMO · NOT OFFICIAL CARRICKFERGUS SC RESULTS"
                : "USER GPX/FIT TRACKS · BIOMETRICS STRIPPED"}
            </span>
            <span {...stylex.attrs(s.badge, s.badgePort)}>
              WORLD SAILING RRS RULE 41 · POST-RACE ASHORE ONLY
            </span>
          </div>

          <div {...stylex.attrs(s.row)}>
            <button
              id="mode-replay"
              type="button"
              disabled={exportingRecap()}
              aria-pressed={mode() === "replay" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "replay" && s.btnActive)}
              onClick={() => setMode("replay")}
            >
              Replay
            </button>
            <button
              id="mode-bartv"
              type="button"
              disabled={exportingRecap()}
              aria-pressed={mode() === "bartv" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "bartv" && s.btnActive)}
              onClick={() => setMode("bartv")}
            >
              Bar-TV (1080p)
            </button>
            <button
              id="mode-protest"
              type="button"
              disabled={exportingRecap()}
              aria-pressed={mode() === "protest" ? "true" : "false"}
              {...stylex.attrs(s.btn, mode() === "protest" && s.btnActive)}
              onClick={() => {
                setMode("protest");
                if (isSynthetic()) {
                  const maxIdx = Math.max(
                    0,
                    analysis().sampleTimesMs.length - 1,
                  );
                  const idx = Math.round(
                    (incidentTsMs() - analysis().startMs) / 1000,
                  );
                  setSampleIndex(Math.max(0, Math.min(maxIdx, idx)));
                }
              }}
            >
              Protest Room
            </button>
            <button
              id="theme-toggle"
              type="button"
              {...stylex.attrs(s.btn)}
              onClick={toggleTheme}
            >
              {isLight() ? "Dark" : "Light"}
            </button>
          </div>
        </header>

        <Show when={mode() === "replay"}>
          <div {...stylex.attrs(s.row)}>
            <button
              id="fleet-24-btn"
              type="button"
              disabled={exportingRecap()}
              aria-pressed={
                fleetSize() === 24 && isSynthetic() ? "true" : "false"
              }
              {...stylex.attrs(
                s.btn,
                fleetSize() === 24 && isSynthetic() && s.btnActive,
              )}
              onClick={() => loadSynthetic(24)}
            >
              24-Boat Demo
            </button>
            <button
              id="fleet-60-btn"
              type="button"
              disabled={exportingRecap()}
              aria-pressed={
                fleetSize() === 60 && isSynthetic() ? "true" : "false"
              }
              {...stylex.attrs(
                s.btn,
                fleetSize() === 60 && isSynthetic() && s.btnActive,
              )}
              onClick={() => loadSynthetic(60)}
            >
              60-Boat Stress Demo
            </button>
            <button
              id="play-toggle"
              type="button"
              disabled={exportingRecap()}
              {...stylex.attrs(s.btn)}
              onClick={() => setPlaying((p) => !p)}
            >
              {playing() ? "Pause" : "Play 15x"}
            </button>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>GPX/FIT</span>
              <input
                id="track-upload"
                type="file"
                multiple
                accept=".gpx,.fit"
                disabled={exportingRecap()}
                {...stylex.attrs(s.fileInput)}
                onChange={(ev) => void handleTrackFiles(ev)}
              />
            </label>
            <label {...stylex.attrs(s.row)}>
              <span {...stylex.attrs(s.meta)}>Handicaps CSV</span>
              <input
                id="handicap-upload"
                type="file"
                accept=".csv,.blw,text/csv"
                disabled={exportingRecap()}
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
                disabled={exportingRecap()}
                value={gunOverrideText()}
                {...stylex.attrs(s.btn)}
                onInput={(ev) => setGunOverrideText(ev.currentTarget.value)}
              />
            </label>
            <select
              id="recap-duration"
              aria-label="Recap clip duration"
              {...stylex.attrs(s.btn)}
              value={String(recapDurationS())}
              disabled={exportingRecap()}
              onChange={(ev) =>
                setRecapDurationS(ev.currentTarget.value === "10" ? 10 : 45)
              }
            >
              <option value="45">45s WhatsApp</option>
              <option value="10">10s Quick</option>
            </select>
            <button
              id="export-recap-btn"
              type="button"
              disabled={exportingRecap()}
              {...stylex.attrs(s.btn)}
              onClick={() => void handleExportRecap()}
            >
              {exportingRecap()
                ? "Recording..."
                : `Export ${recapDurationS()}s 9:16 Recap`}
            </button>
          </div>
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
                <span {...stylex.attrs(s.meta)}>Inside Boat</span>
                <select
                  id="protest-inside"
                  {...stylex.attrs(s.btn)}
                  value={insideBoatId()}
                  onChange={(ev) => setInsideBoatId(ev.currentTarget.value)}
                >
                  <For each={boatIds()}>
                    {(id) => <option value={id}>{id}</option>}
                  </For>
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
                  <For each={boatIds()}>
                    {(id) => <option value={id}>{id}</option>}
                  </For>
                </select>
              </label>
              <label {...stylex.attrs(s.row)}>
                <input
                  id="gps-rings-toggle"
                  type="checkbox"
                  checked={showGpsRings()}
                  onChange={(ev) => setShowGpsRings(ev.currentTarget.checked)}
                />
                <span {...stylex.attrs(s.meta)}>
                  3.5–5.0m GPS uncertainty rings
                </span>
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
                onInput={(ev) =>
                  setClockSkewMs(Number.parseInt(ev.currentTarget.value, 10))
                }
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
                    Zone {v().zoneRadiusM.toFixed(1)}m · Separation{" "}
                    {v().separationM.toFixed(1)}m · Combined GPS error ±
                    {v().combinedErrorM.toFixed(1)}m
                  </span>
                </div>
              )}
            </Show>
          </div>
        </Show>

        <div {...stylex.attrs(s.grid)}>
          <div {...stylex.attrs(s.panel)}>
            <FleetWebGPUStage
              course={CARRICKFERGUS_COURSE}
              analysis={analysis()}
              sampleIndex={sampleIndex()}
              mode={mode()}
              isLightTheme={isLight()}
              showGpsRings={showGpsRings()}
              verdict={verdict()}
              onCanvasReady={(gl, hud, rfn) => {
                glCanvas = gl;
                hudCanvas = hud;
                renderFrameNow = rfn ?? null;
              }}
            />
            <label {...stylex.attrs(s.meta)}>
              Race clock:{" "}
              {(() => {
                const curTs =
                  analysis().sampleTimesMs[
                    Math.max(
                      0,
                      Math.min(
                        analysis().sampleTimesMs.length - 1,
                        sampleIndex(),
                      ),
                    )
                  ] ?? analysis().raceStartMs;
                const relS = Math.round(
                  (curTs - analysis().raceStartMs) / 1000,
                );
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
                max={Math.max(1, analysis().sampleTimesMs.length - 1)}
                step={1}
                value={sampleIndex()}
                onInput={(ev) =>
                  setSampleIndex(Number.parseInt(ev.currentTarget.value, 10))
                }
              />
            </label>
          </div>

          <aside {...stylex.attrs(s.panel)}>
            <h2 {...stylex.attrs(s.panelTitle)}>
              Corrected Club Standings (
              {activeScheme() === "py" ? "Dinghy PY" : "Cruiser BLYC TCC"})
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
                {...stylex.attrs(
                  s.btn,
                  activeScheme() === "tcc" && s.btnActive,
                )}
                onClick={() => setActiveScheme("tcc")}
              >
                Cruiser BLYC TCC
              </button>
            </div>
            <div {...stylex.attrs(s.row)}>
              <For each={CARRICKFERGUS_COURSE.roundingSequence}>
                {(mk, idx) => (
                  <button
                    type="button"
                    aria-pressed={markSeqIdx() === idx() ? "true" : "false"}
                    {...stylex.attrs(
                      s.btn,
                      markSeqIdx() === idx() && s.btnActive,
                    )}
                    onClick={() => setMarkSeqIdx(idx())}
                  >
                    {idx() === CARRICKFERGUS_COURSE.roundingSequence.length - 1
                      ? "Finish"
                      : `${mk}${idx() + 1}`}
                  </button>
                )}
              </For>
            </div>
            <div
              {...stylex.attrs(
                s.tableWrap,
                mode() === "bartv" && s.tableWrapTv,
              )}
            >
              <table
                {...stylex.attrs(s.table, mode() === "bartv" && s.tvStandings)}
              >
                <thead>
                  <tr>
                    <th {...stylex.attrs(s.th)}>Pos</th>
                    <th {...stylex.attrs(s.th)}>Sail</th>
                    <th {...stylex.attrs(s.th)}>Class</th>
                    <th {...stylex.attrs(s.th)}>Corrected</th>
                  </tr>
                </thead>
                <tbody>
                  <For
                    each={activeStandings().slice(
                      0,
                      mode() === "bartv" ? 12 : 60,
                    )}
                  >
                    {(row) => (
                      <tr>
                        <td {...stylex.attrs(s.td)}>P{row.position}</td>
                        <td {...stylex.attrs(s.td)}>{row.boatId}</td>
                        <td {...stylex.attrs(s.td)}>
                          {row.fleetClass} ({row.scheme.toUpperCase()}{" "}
                          {row.rating})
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
