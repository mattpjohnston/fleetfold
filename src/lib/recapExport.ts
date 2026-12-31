import type { FleetRaceAnalysis } from "./sailingEngine";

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
  onSeekSample: (sampleIndex: number) => void;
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
  const top3 = opts.analysis.finishStandings.slice(0, 3);
  opts.onSeekSample(0);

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

      ctx.fillStyle = "#061018";
      ctx.fillRect(0, 0, out.width, out.height);
      ctx.fillStyle = "#eef5fa";
      ctx.font = "700 32px 'Instrument Sans', system-ui, sans-serif";
      ctx.fillText("FleetFold 3D Recap", 36, 72);
      ctx.font = "500 18px 'Paper Mono', monospace";
      ctx.fillStyle = "#9db3c6";
      ctx.fillText(opts.courseName.slice(0, 42), 36, 108);

      // Center stage crop into vertical frame; guard zero-sized canvases in Canvas2D fallback
      if (opts.sourceCanvas.width > 0 && opts.sourceCanvas.height > 0) {
        ctx.drawImage(opts.sourceCanvas, 20, 148, 680, 680);
      }
      if (
        opts.hudCanvas &&
        opts.hudCanvas.width > 0 &&
        opts.hudCanvas.height > 0
      ) {
        ctx.drawImage(opts.hudCanvas, 20, 148, 680, 680);
      }

      // Dynamic chapter label & corrected standings footer
      const chapter =
        frac < 0.2
          ? "START"
          : frac < 0.45
            ? "BEAT 1"
            : frac < 0.65
              ? "MARK 1 PY / BLYC STANDINGS"
              : frac < 0.85
                ? "BEAT 2 · WIND SHIFT"
                : "FINISH PODIUM";
      ctx.fillStyle = "#38bdf8";
      ctx.font = "700 24px 'Paper Mono', monospace";
      ctx.fillText(chapter, 36, 886);

      ctx.fillStyle = "#eef5fa";
      ctx.font = "600 22px 'Paper Mono', monospace";
      top3.forEach((row, i) => {
        ctx.fillText(
          `P${row.position} ${row.boatId} (${row.scheme.toUpperCase()} ${row.rating}) ${row.correctedS.toFixed(0)}s`,
          36,
          948 + i * 44,
        );
      });

      ctx.fillStyle = "#9db3c6";
      ctx.font = "500 15px 'Paper Mono', monospace";
      ctx.fillText(
        "SYNTHETIC / POST-RACE ONLY · RRS RULE 41 · NOT FOR NAVIGATION",
        36,
        1228,
      );

      if (elapsed >= totalMs) {
        recorder.stop();
        return;
      }
      // Schedule next sample so the stage renders it before the next rAF draw.
      opts.onSeekSample(Math.floor(frac * maxIdx));
      requestAnimationFrame(drawTick);
    };

    // Wait one rAF so sample 0 renders on the stage before starting capture.
    requestAnimationFrame(() => {
      started = performance.now();
      recorder.start(250);
      drawTick();
    });
  });
}
