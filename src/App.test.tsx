// @vitest-environment happy-dom
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "./App";

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 15));
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
  document.body.innerHTML = "";
});

describe("FleetFold App", () => {
  it("renders synthetic Carrickfergus demo, Rule 41 notice, and Protest Room verdict", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    cleanups.push(render(() => <App />, container));
    await flush();

    expect(container.textContent).toContain("SYNTHETIC DEMO");
    expect(container.textContent).toContain("WORLD SAILING RRS RULE 41");
    expect(container.textContent).toContain("NOT FOR NAVIGATION");

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();
    expect(container.textContent).toContain("INDETERMINATE (WITHIN GPS ERROR)");

    container.querySelector<HTMLButtonElement>("#mode-bartv")?.click();
    await flush();
    expect(
      container.querySelector("#mode-bartv")?.getAttribute("aria-pressed"),
    ).toBe("true");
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
    Object.defineProperty(input, "files", {
      value: [file],
      configurable: true,
    });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    await flush();

    expect(container.textContent).toContain("Imported 1 track(s)");
    expect(container.textContent).toContain(
      "clipped to water box / ±10 min window",
    );

    container.querySelector<HTMLButtonElement>("#mode-protest")?.click();
    await flush();
    expect(container.textContent).toContain("POST-RACE ADVISORY ONLY");
    expect(container.querySelector("#protest-inside")?.textContent).toContain(
      "GBR99",
    );
  });
});
