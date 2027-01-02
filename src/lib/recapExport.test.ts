// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSyntheticFleet } from "../data/carrickfergusDemo";
import { exportVerticalRecap } from "./recapExport";
import { evaluateFleetRace } from "./sailingEngine";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
}

function setupRecapHarness() {
  const events: string[] = [];
  const loadedSpecs: string[] = [];
  const drawnFonts: string[] = [];
  const rafQueue: FrameRequestCallback[] = [];
  let nowMs = 0;

  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(performance, "now").mockImplementation(() => nowMs);

  const flushAnimationFrames = (stepMs = 16) => {
    const pending = rafQueue.splice(0, rafQueue.length);
    for (const cb of pending) {
      nowMs += stepMs;
      cb(nowMs);
    }
  };

  let resolveReady!: () => void;
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  let resolveLoads!: () => void;
  const loadsPromise = new Promise<void>((resolve) => {
    resolveLoads = resolve;
  });

  const fakeFonts = {
    load: vi.fn((spec: string) => {
      loadedSpecs.push(spec);
      events.push(`fonts.load:${spec}`);
      return loadsPromise.then(() => []);
    }),
    ready: readyPromise,
  };
  Object.defineProperty(document, "fonts", {
    value: fakeFonts,
    configurable: true,
  });

  let currentFont = "";
  const fakeCtx = {
    fillStyle: "",
    set font(value: string) {
      currentFont = value;
    },
    get font() {
      return currentFont;
    },
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn((_text: string) => {
      events.push(`fillText:${currentFont}`);
      drawnFonts.push(currentFont);
    }),
  };

  const origGetContext = HTMLCanvasElement.prototype.getContext;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    contextId: string,
    options?: unknown,
  ): RenderingContext | null {
    if (contextId === "2d") {
      return fakeCtx as unknown as CanvasRenderingContext2D;
    }
    return origGetContext.call(
      this,
      contextId as "2d",
      options as CanvasRenderingContext2DSettings,
    );
  });

  const fakeTrack = { stop: vi.fn() };
  const fakeStream = { getTracks: () => [fakeTrack] };
  Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
    value: vi.fn(() => fakeStream),
    configurable: true,
  });

  class FakeMediaRecorder {
    static isTypeSupported = (mime: string) => mime === "video/mp4";
    ondataavailable: ((ev: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    onerror: (() => void) | null = null;

    start(): void {
      events.push("recorder.start");
    }

    stop(): void {
      events.push("recorder.stop");
      this.ondataavailable?.({ data: new Blob(["ok"], { type: "video/mp4" }) });
      this.onstop?.();
    }
  }
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);

  const fix24 = generateSyntheticFleet(24);
  const analysis = evaluateFleetRace(fix24.tracks, fix24.course, fix24.handicaps);
  const sourceCanvas = document.createElement("canvas");
  sourceCanvas.width = 400;
  sourceCanvas.height = 400;

  const exportPromise = exportVerticalRecap({
    sourceCanvas,
    hudCanvas: null,
    analysis,
    courseName: fix24.course.name,
    activeScheme: "py",
    isSynthetic: true,
    onSeekSample: vi.fn(),
    durationMs: 10,
  });

  return {
    events,
    loadedSpecs,
    drawnFonts,
    fakeFonts,
    fakeTrack,
    flushAnimationFrames,
    resolveLoads,
    resolveReady,
    exportPromise,
  };
}

describe("Recap export typography", () => {
  it.each([{ first: "loads" as const }, { first: "ready" as const }])(
    "blocks recording and canvas drawing until both font loads and document.fonts.ready resolve ($first resolves first)",
    async ({ first }) => {
      const h = setupRecapHarness();

      // Stage 1: both pending -> flushing rAF must not start recording or drawing.
      await flushMicrotasks();
      h.flushAnimationFrames();
      expect(h.fakeFonts.load).toHaveBeenCalledTimes(5);
      expect(h.events).not.toContain("recorder.start");
      expect(h.drawnFonts).toHaveLength(0);

      // Stage 2: resolve only one barrier -> still blocked while the other is pending.
      if (first === "loads") {
        h.resolveLoads();
      } else {
        h.resolveReady();
      }
      await flushMicrotasks();
      h.flushAnimationFrames();
      expect(h.events).not.toContain("recorder.start");
      expect(h.drawnFonts).toHaveLength(0);

      // Stage 3: resolve the remaining barrier -> now recording and drawing proceed.
      if (first === "loads") {
        h.resolveReady();
      } else {
        h.resolveLoads();
      }
      await flushMicrotasks();
      h.flushAnimationFrames();
      h.flushAnimationFrames();

      const res = await h.exportPromise;
      expect(res.extension).toBe("mp4");
      expect(res.mimeType).toBe("video/mp4");
      expect(h.fakeTrack.stop).toHaveBeenCalled();

      expect(h.loadedSpecs).toEqual(
        expect.arrayContaining([
          expect.stringContaining("'Geist'"),
          expect.stringContaining("500 18px 'Paper Mono'"),
          expect.stringContaining("600 22px 'Paper Mono'"),
          expect.stringContaining("700 24px 'Paper Mono'"),
          expect.stringContaining("500 13px 'Paper Mono'"),
        ]),
      );

      const startIdx = h.events.indexOf("recorder.start");
      const firstDrawIdx = h.events.findIndex((e) => e.startsWith("fillText:"));
      expect(startIdx).toBeGreaterThan(0);
      expect(firstDrawIdx).toBeGreaterThan(startIdx);
      for (const ev of h.events.slice(0, startIdx)) {
        expect(ev).toMatch(/^fonts\.load:/);
      }

      expect(h.drawnFonts.some((f) => f.includes("'Geist'"))).toBe(true);
      expect(h.drawnFonts.some((f) => f.includes("'Paper Mono'"))).toBe(true);
      for (const f of h.drawnFonts) {
        expect(f).not.toMatch(/instrument\s*sans/i);
      }
    },
  );
});
