import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function readText(relPath: string): string {
  return readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function assertWoff2(relPath: string): void {
  const full = path.join(REPO_ROOT, relPath);
  expect(existsSync(full), `missing bundled font: ${relPath}`).toBe(true);
  expect(statSync(full).size).toBeGreaterThan(10_000);
  const header = readFileSync(full).subarray(0, 4).toString("ascii");
  expect(header).toBe("wOF2");
}

describe("Bundled Geist Sans and Paper Mono typography assets", () => {
  it("bundles Geist variable WOFF2, Paper Mono 400-700 WOFF2s, and OFL notices with no Instrument Sans leftovers", () => {
    expect(existsSync(path.join(REPO_ROOT, "public/fonts/instrument-sans"))).toBe(false);

    assertWoff2("public/fonts/geist/Geist[wght].woff2");
    assertWoff2("public/fonts/paper-mono/PaperMono-Regular.woff2");
    assertWoff2("public/fonts/paper-mono/PaperMono-Medium.woff2");
    assertWoff2("public/fonts/paper-mono/PaperMono-SemiBold.woff2");
    assertWoff2("public/fonts/paper-mono/PaperMono-Bold.woff2");

    const geistOfl = readText("public/fonts/geist/OFL.txt");
    expect(geistOfl).toContain("SIL OPEN FONT LICENSE");
    expect(geistOfl).toContain("Geist");
    for (const line of geistOfl.split(/\r?\n/)) {
      expect(line).toBe(line.trimEnd());
    }

    const paperOfl = readText("public/fonts/paper-mono/OFL.txt");
    expect(paperOfl).toContain("SIL OPEN FONT LICENSE");
    expect(paperOfl).toContain("Paper-Mono");
  });

  it("registers Geist 100-900 and Paper Mono 400/500/600/700 in global.css and removes Instrument Sans", () => {
    const css = readText("src/styles/global.css");
    const indexHtml = readText("index.html");
    const recapSrc = readText("src/lib/recapExport.ts");
    const stageSrc = readText("src/components/FleetWebGPUStage.tsx");

    for (const text of [css, indexHtml, recapSrc, stageSrc]) {
      expect(text).not.toMatch(/instrument[\s-]*sans/i);
    }

    const faceBlocks = Array.from(css.matchAll(/@font-face\s*\{([^}]*)\}/g)).map((m) => m[1]!);
    const hasFace = (family: string, weight: string, urlPath: string) =>
      faceBlocks.some(
        (block) =>
          block.includes(`font-family: "${family}"`) &&
          block.includes(`font-weight: ${weight};`) &&
          block.includes(`url("${urlPath}") format("woff2")`),
      );

    expect(hasFace("Geist", "100 900", "/fonts/geist/Geist[wght].woff2")).toBe(true);
    expect(hasFace("Paper Mono", "400", "/fonts/paper-mono/PaperMono-Regular.woff2")).toBe(true);
    expect(hasFace("Paper Mono", "500", "/fonts/paper-mono/PaperMono-Medium.woff2")).toBe(true);
    expect(hasFace("Paper Mono", "600", "/fonts/paper-mono/PaperMono-SemiBold.woff2")).toBe(true);
    expect(hasFace("Paper Mono", "700", "/fonts/paper-mono/PaperMono-Bold.woff2")).toBe(true);

    expect(css).toMatch(/--font-sans:\s*"Geist",/);
    expect(css).toMatch(/--font-mono:\s*"Paper Mono",/);
  });
});
