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
});
