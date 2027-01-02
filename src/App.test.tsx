// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { CARRICKFERGUS_COURSE } from "./data/carrickfergusDemo";

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.useRealTimers();
  while (cleanups.length > 0) cleanups.pop()?.();
  document.body.innerHTML = "";
});

function uploadFiles(input: HTMLInputElement, files: File[]) {
  Object.defineProperty(input, "files", {
    value: files,
    configurable: true,
  });
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

describe("FleetFold App", () => {
  it("renders synthetic Carrickfergus demo, Rule 41 notice, Protest Room verdict, and omits removed recap/.blw UI", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    expect(container.textContent).toContain("SYNTHETIC DEMO");
    expect(container.textContent).toContain("WORLD SAILING RRS RULE 41");
    expect(container.textContent).toContain("NOT FOR NAVIGATION");
    expect(container.querySelector("#export-recap-btn")).toBeNull();
    expect(container.querySelector("#recap-duration")).toBeNull();
    expect(container.querySelector<HTMLInputElement>("#handicap-upload")?.accept).not.toContain(
      ".blw",
    );

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();
    expect(container.textContent).toContain("INDETERMINATE (WITHIN GPS ERROR)");

    container.querySelector<HTMLButtonElement>("#mode-bartv")?.click();
    await flush();
    expect(container.querySelector("#mode-bartv")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("clips out-of-bounds drive-home points on GPX upload and renders Protest Room safely", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="54.710" lon="-5.804"><time>2026-07-08T18:00:00Z</time></trkpt>
  <trkpt lat="54.711" lon="-5.804"><time>2026-07-08T18:00:05Z</time></trkpt>
  <trkpt lat="54.597" lon="-5.930"><time>2026-07-08T18:45:00Z</time></trkpt>
</trkseg></trk></gpx>`;
    const input = container.querySelector<HTMLInputElement>("#track-upload")!;
    const file = new File([gpx], "gbr99.gpx", { type: "application/gpx+xml" });
    uploadFiles(input, [file]);
    await flush();
    await flush();

    expect(container.textContent).toContain("Imported 1 track(s)");
    expect(container.textContent).toContain("clipped to water box / ±10 min window");

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();
    expect(container.textContent).toContain("POST-RACE ADVISORY ONLY");
    expect(container.querySelector("#protest-inside")?.textContent).toContain("GBR99");
  });

  it("sizes Protest Room zone from nearer boat and allows selecting protest mark (#7)", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();

    const insideSel = container.querySelector<HTMLSelectElement>("#protest-inside")!;
    const outsideSel = container.querySelector<HTMLSelectElement>("#protest-outside")!;
    insideSel.value = "IRL 1812";
    insideSel.dispatchEvent(new Event("change", { bubbles: true }));
    outsideSel.value = "GBR 4512";
    outsideSel.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();

    expect(container.textContent).toContain("Zone 12.6m");
    expect(container.textContent).toContain("INDETERMINATE (WITHIN GPS ERROR)");

    const markSel = container.querySelector<HTMLSelectElement>("#protest-mark");
    expect(markSel).not.toBeNull();
    markSel!.value = "G";
    markSel!.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(markSel!.value).toBe("G");
  });

  it("clears synthetic demo handicaps when uploading user tracks with matching sail numbers (#8)", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    const marks = Object.fromEntries(CARRICKFERGUS_COURSE.marks.map((m) => [m.id, m]));
    const seqPts = CARRICKFERGUS_COURSE.roundingSequence
      .map((id, i) => {
        const mk = marks[id]!;
        const sec = String(i * 15).padStart(2, "0");
        const min = String(1 + Math.floor((i * 15) / 60)).padStart(2, "0");
        return `<trkpt lat="${mk.lat}" lon="${mk.lon}"><time>2026-07-08T18:${min}:${sec}Z</time></trkpt>`;
      })
      .join("\n");
    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="${CARRICKFERGUS_COURSE.startLine[0].lat}" lon="${CARRICKFERGUS_COURSE.startLine[0].lon}"><time>2026-07-08T18:00:00Z</time></trkpt>
  ${seqPts}
</trkseg></trk></gpx>`;
    const input = container.querySelector<HTMLInputElement>("#track-upload")!;
    uploadFiles(input, [new File([gpx], "GBR 4522.gpx", { type: "application/gpx+xml" })]);
    await flush();
    await flush();

    expect(container.textContent).toContain("GBR 4522");
    expect(container.textContent).toContain("Open (PY 1000)");
    expect(container.textContent).not.toContain("GP14 (PY 1138)");

    // Uploading a club handicap CSV and then re-uploading tracks preserves the club CSV handicaps.
    const handicapCsv =
      '"sail","boat","class","scheme","rating","hull_length_m"\n"GBR 4522","Club Boat","ILCA 6","py","1150","4.2"\n';
    uploadFiles(container.querySelector<HTMLInputElement>("#handicap-upload")!, [
      new File([handicapCsv], "club.csv", { type: "text/csv" }),
    ]);
    await flush();
    uploadFiles(input, [new File([gpx], "GBR 4522.gpx", { type: "application/gpx+xml" })]);
    await flush();
    await flush();
    expect(container.textContent).toContain("ILCA 6 (PY 1150)");
  });

  it("validates Gun UTC strictly and shows inline error instead of rolling over invalid times (#10)", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="54.710" lon="-5.804"><time>2026-07-08T18:00:00Z</time></trkpt>
  <trkpt lat="54.711" lon="-5.804"><time>2026-07-08T18:00:05Z</time></trkpt>
</trkseg></trk></gpx>`;
    uploadFiles(container.querySelector<HTMLInputElement>("#track-upload")!, [
      new File([gpx], "testboat.gpx", { type: "application/gpx+xml" }),
    ]);
    await flush();
    await flush();

    const gunInput = container.querySelector<HTMLInputElement>("#race-gun-input")!;
    gunInput.value = "18:00:00";
    gunInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(container.textContent).toContain("(gun set)");
    expect(container.querySelector('[role="alert"]')).toBeNull();

    gunInput.value = "18:60:00";
    gunInput.dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
    expect(gunInput.getAttribute("aria-invalid")).toBe("true");
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/invalid/i);
    expect(container.textContent).not.toContain("(gun set)");
    expect(container.textContent).not.toContain("-60m00s");
  });

  it("advances Play 15x to maxIdx cleanly on a 4-point race instead of modulo-freezing at 0 (#11)", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    const gpx = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1"><trk><trkseg>
  <trkpt lat="54.7100" lon="-5.8040"><time>2026-07-08T18:00:00Z</time></trkpt>
  <trkpt lat="54.7103" lon="-5.8040"><time>2026-07-08T18:00:01Z</time></trkpt>
  <trkpt lat="54.7106" lon="-5.8040"><time>2026-07-08T18:00:02Z</time></trkpt>
  <trkpt lat="54.7109" lon="-5.8040"><time>2026-07-08T18:00:03Z</time></trkpt>
</trkseg></trk></gpx>`;
    uploadFiles(container.querySelector<HTMLInputElement>("#track-upload")!, [
      new File([gpx], "short.gpx", { type: "application/gpx+xml" }),
    ]);
    await flush();
    await flush();

    const scrubber = container.querySelector<HTMLInputElement>("#race-scrubber")!;
    expect(scrubber.max).toBe("3");
    expect(scrubber.value).toBe("0");

    vi.useFakeTimers();
    container.querySelector<HTMLButtonElement>("#play-toggle")?.click();
    await vi.advanceTimersByTimeAsync(250);
    expect(scrubber.value).toBe("3");
  });

  it("imports a custom club course JSON and accepts tracks from that harbour", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    const customCourseJson = JSON.stringify({
      name: "Strangford Regatta",
      marks: [
        { id: "N1", label: "North Mark", lat: 54.48, lon: -5.62 },
        { id: "S1", label: "South Mark", lat: 54.47, lon: -5.625 },
      ],
      roundingSequence: ["N1", "S1"],
    });
    const courseInput = container.querySelector<HTMLInputElement>("#course-upload")!;
    uploadFiles(courseInput, [
      new File([customCourseJson], "strangford.json", { type: "application/json" }),
    ]);
    await flush();

    expect(container.textContent).toContain("Strangford Regatta");
    expect(container.textContent).toContain("Loaded custom course");

    const trackCsv = [
      "timestamp,lat,lon,sog_mps",
      "2026-07-08T18:00:00Z,54.471,-5.624,3.0",
      "2026-07-08T18:01:00Z,54.480,-5.620,3.0",
      "2026-07-08T18:02:00Z,54.470,-5.625,3.0",
    ].join("\n");
    uploadFiles(container.querySelector<HTMLInputElement>("#track-upload")!, [
      new File([trackCsv], "strangford_boat.csv", { type: "text/csv" }),
    ]);
    await flush();
    await flush();

    expect(container.textContent).toContain("Imported 1 track(s)");
    expect(container.textContent).toContain("STRANGFORD_BOAT");

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();
    expect(container.querySelector("#protest-mark")?.textContent).toContain("N1 · North Mark");

    // Importing another custom course clears previously uploaded user tracks instead of keeping old-harbour fixes.
    container.querySelector<HTMLButtonElement>("#mode-replay")?.click();
    await flush();
    const sydneyJson = JSON.stringify({
      name: "Sydney Harbour",
      marks: [
        { id: "SYD1", label: "Shark Island", lat: -33.859, lon: 151.258 },
        { id: "SYD2", label: "Bradley Head", lat: -33.853, lon: 151.246 },
      ],
    });
    uploadFiles(container.querySelector<HTMLInputElement>("#course-upload")!, [
      new File([sydneyJson], "sydney.json", { type: "application/json" }),
    ]);
    await flush();

    expect(container.textContent).toContain("Sydney Harbour");
    expect(container.textContent).toContain("Cleared previous tracks");
    expect(container.textContent).not.toContain("STRANGFORD_BOAT");
  });
});
