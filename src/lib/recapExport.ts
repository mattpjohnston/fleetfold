import type { FleetRaceAnalysis } from "./sailingEngine";

const RECAP_FONT_SPECS = [
  "700 32px 'Geist'",
  "500 18px 'Paper Mono'",
  "700 24px 'Paper Mono'",
  "600 22px 'Paper Mono'",
  "500 13px 'Paper Mono'",
] as const;

async function ensureRecapFontsLoaded(): Promise<void> {
  if (typeof document === "undefined" || !("fonts" in document)) return;
  const fonts = document.fonts;
  if (!fonts) return;
  try {
    if (typeof fonts.load === "function") {
      await Promise.allSettled(RECAP_FONT_SPECS.map((spec) => fonts.load(spec)));
    }
    if (fonts.ready) {
      await fonts.ready;
    }
  } catch {
    // Allow fallback fonts if FontFace loading is unavailable in a test environment.
  }
}

export interface RecapExportResult {
  blob: Blob;
  mimeType: string;
  extension: "mp4" | "webm";
  durationS: number;
}

/**
 * Scripted 45-second vertical 9:16 (720x1280) WhatsApp recap capture.
 * Uses MediaRecorder with video/mp4 when supported, falling back to video/webm.
 */
export async function exportVerticalRecap(opts: {
  sourceCanvas: HTMLCanvasElement;
  hudCanvas: HTMLCanvasElement | null;
  analysis: FleetRaceAnalysis;
  courseName: string;
  activeScheme: "py" | "tcc";
  isSynthetic: boolean;
  onSeekSample: (sampleIndex: number) => void;
  onRenderFrame?: (() => void) | null;
  durationMs?: number;
}): Promise<RecapExportResult> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error("MediaRecorder is not supported in this browser.");
  }
  const preferredMime = [
    "video/mp4",
    "video/webm;codecs=vp9",
    "video/webm",
  ].find((m) => MediaRecorder.isTypeSupported(m));
  if (!preferredMime) {
    throw new Error("No supported MP4 or WebM video encoder found.");
  }

  const out = document.createElement("canvas");
  out.width = 720;
  out.height = 1280;
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Could not acquire 2D recap canvas context.");

  await ensureRecapFontsLoaded();

  const stream = out.captureStream(30);
  const recorder = new MediaRecorder(stream, {
    mimeType: preferredMime,
    videoBitsPerSecond: 2_500_000,
  });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data.size > 0) chunks.push(ev.data);
  };

  const totalMs = opts.durationMs ?? 45_000;
  const maxIdx = Math.max(0, opts.analysis.sampleTimesMs.length - 1);
  const schemeSeqs = opts.analysis.standingsBySchemeBySeq[opts.activeScheme];
  const mark1Top3 = (schemeSeqs[0] ?? []).slice(0, 3);
  const finishTop3 = (
    opts.analysis.finishStandingsByScheme[opts.activeScheme] ?? []
  ).slice(0, 3);
  const firstMarkMedianMs = opts.analysis.roundingsBySeq[0]?.length
    ? opts.analysis.roundingsBySeq[0]
        .map((r) => r.roundingMs)
        .sort((a, b) => a - b)[
        Math.floor(opts.analysis.roundingsBySeq[0].length / 2)
      ]!
    : opts.analysis.startMs +
      Math.round((opts.analysis.endMs - opts.analysis.startMs) * 0.45);
  const mark1Frac =
    opts.analysis.endMs > opts.analysis.startMs
      ? Math.max(
          0.25,
          Math.min(
            0.75,
            (firstMarkMedianMs - opts.analysis.startMs) /
              (opts.analysis.endMs - opts.analysis.startMs),
          ),
        )
      : 0.45;
  opts.onSeekSample(0);

  const drawCenteredSquareCrop = (canvas: HTMLCanvasElement) => {
    const sw = canvas.width;
    const sh = canvas.height;
    if (sw <= 0 || sh <= 0) return;
    const side = Math.min(sw, sh);
    const sx = (sw - side) / 2;
    const sy = (sh - side) / 2;
    ctx.drawImage(canvas, sx, sy, side, side, 20, 148, 680, 680);
  };

  return await new Promise<RecapExportResult>((resolve, reject) => {
    let started = 0;
    recorder.onerror = () => {
      for (const track of stream.getTracks()) track.stop();
      reject(new Error("Video encoding failed."));
    };
    recorder.onstop = () => {
      for (const track of stream.getTracks()) track.stop();
      const ext: "mp4" | "webm" = preferredMime.startsWith("video/mp4")
        ? "mp4"
        : "webm";
      resolve({
        blob: new Blob(chunks, { type: preferredMime }),
        mimeType: preferredMime,
        extension: ext,
        durationS: Math.round(totalMs / 1000),
      });
    };

    const drawTick = () => {
      const elapsed = performance.now() - started;
      const frac = Math.min(1, elapsed / totalMs);
      // Render immediately before reading canvas so WebGL2 frames without preserveDrawingBuffer stay live.
      opts.onRenderFrame?.();

      ctx.fillStyle = "#061018";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.fillStyle = "#eef5fa";
      ctx.font = "700 32px 'Geist', ui-sans-serif, system-ui, sans-serif";
      ctx.fillText("FleetFold 3D Recap", 36, 72);
      ctx.font = "500 18px 'Paper Mono', monospace";
      ctx.fillStyle = "#9db3c6";
      ctx.fillText(opts.courseName.slice(0, 42), 36, 108);

      drawCenteredSquareCrop(opts.sourceCanvas);
      if (opts.hudCanvas) {
        drawCenteredSquareCrop(opts.hudCanvas);
      }

      const showMark1 = frac < mark1Frac + 0.15;
      const activeRows =
        showMark1 && mark1Top3.length > 0 ? mark1Top3 : finishTop3;
      const schemeLbl = opts.activeScheme === "py" ? "PY" : "BLYC TCC";
      const chapter =
        frac < 0.12
          ? "START"
          : frac < mark1Frac
            ? "BEAT 1"
            : frac < mark1Frac + 0.15
              ? `MARK 1 ${schemeLbl} STANDINGS`
              : frac < 0.85
                ? "BEAT 2 · WIND SHIFT"
                : `FINISH PODIUM (${schemeLbl})`;
      ctx.fillStyle = "#38bdf8";
      ctx.font = "700 24px 'Paper Mono', monospace";
      ctx.fillText(chapter, 36, 886);

      ctx.fillStyle = "#eef5fa";
      ctx.font = "600 22px 'Paper Mono', monospace";
      activeRows.forEach((row, i) => {
        ctx.fillText(
          `P${row.position} ${row.boatId} (${row.scheme.toUpperCase()} ${row.rating}) ${row.correctedS.toFixed(0)}s`,
          36,
          948 + i * 44,
        );
      });

      ctx.fillStyle = "#9db3c6";
      ctx.font = "500 13px 'Paper Mono', monospace";
      ctx.fillText(
        opts.isSynthetic
          ? "SYNTHETIC · OSM coastline · ODbL · RRS RULE 41 · NOT FOR NAVIGATION"
          : "USER TRACKS · OSM coastline · ODbL · RRS RULE 41 · NOT FOR NAVIGATION",
        36,
        1228,
      );

      if (elapsed >= totalMs) {
        recorder.stop();
        return;
      }
      opts.onSeekSample(Math.floor(frac * maxIdx));
      requestAnimationFrame(drawTick);
    };

    requestAnimationFrame(() => {
      started = performance.now();
      recorder.start(250);
      drawTick();
    });
  });
}
