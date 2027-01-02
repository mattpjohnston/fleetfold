import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runCli } from "./analyze";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI_BIN = path.join(REPO_ROOT, "bin/fleetfold.ts");

function invokeSubprocess(args: string[]): { exitCode: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [CLI_BIN, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { exitCode: 0, stdout, stderr: "" };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      exitCode: e.status ?? 1,
      stdout: typeof e.stdout === "string" ? e.stdout : "",
      stderr: typeof e.stderr === "string" ? e.stderr : "",
    };
  }
}

describe("fleetfold analyze --json CLI", () => {
  it("runs bin/fleetfold.ts as a real subprocess for --demo --json with clean stdout/stderr", () => {
    const sub = invokeSubprocess(["analyze", "--demo", "24", "--json"]);
    expect(sub.exitCode).toBe(0);
    expect(sub.stderr).toBe("");

    const inProc = runCli(["analyze", "--demo", "24", "--json"]);
    expect(inProc.exitCode).toBe(0);
    expect(sub.stdout).toBe(inProc.stdout);

    const parsed = JSON.parse(sub.stdout) as {
      schemaVersion: string;
      isSynthetic: boolean;
      rule41Notice: string;
      race: { boatCount: number; durationS: number };
      standings: { py: unknown[]; tcc: unknown[] };
      windShifts: { okWindows: number; baselineTwdDeg: number | null };
      protest: {
        markId: string;
        verdict: string;
        zoneRadiusM: number;
        nearerBoatId: string | null;
      };
    };
    expect(parsed.schemaVersion).toBe("fleetfold.analyze.v1");
    expect(parsed.isSynthetic).toBe(true);
    expect(parsed.rule41Notice).toContain("POST-RACE ADVISORY ONLY");
    expect(parsed.race.boatCount).toBe(24);
    expect(parsed.standings.py.length).toBeGreaterThanOrEqual(10);
    expect(parsed.standings.tcc.length).toBeGreaterThanOrEqual(10);
    expect(parsed.windShifts.okWindows).toBeGreaterThan(0);
    expect(parsed.protest.markId).toBe("W");
    expect(parsed.protest.verdict).toBe("indeterminate_within_gps_error");
    expect(parsed.protest.zoneRadiusM).toBeCloseTo(12.0, 1);
  });

  it("prints help, version, and usage errors with proper exit codes", () => {
    const help = runCli(["analyze", "--help"]);
    expect(help.exitCode).toBe(0);
    expect(help.stderr).toBe("");
    expect(help.stdout).toContain("fleetfold analyze");

    const ver = runCli(["--version"]);
    expect(ver.exitCode).toBe(0);
    expect(ver.stdout.trim()).toBe("fleetfold 0.1.0");

    const missing = runCli(["analyze"]);
    expect(missing.exitCode).toBe(2);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("--demo");
  });

  it("analyzes custom course marks, GPX/CSV/FIT tracks, handicaps, and RRS 18.2(a)(2) first-to-zone protest", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "fleetfold-cli-"));
    try {
      const coursePath = path.join(dir, "club-course.json");
      const markLat = 54.48;
      const markLon = -5.62;
      writeFileSync(
        coursePath,
        JSON.stringify({
          name: "Custom Club Night",
          marks: [
            { id: "M1", label: "Mark 1", lat: markLat, lon: markLon },
            { id: "M2", label: "Mark 2", lat: 54.474, lon: -5.62 },
          ],
          roundingSequence: ["M1", "M2"],
        }),
      );

      const handicapsPath = path.join(dir, "handicaps.csv");
      writeFileSync(
        handicapsPath,
        '"sail","boat","class","scheme","rating","hull_length_m"\n"OUTSIDE","Boat, One","FF","py","1024","6.0"\n"INSIDE","Boat Two","FF","py","1024","6.0"\n',
      );

      const degPerM = 180 / (Math.PI * 6_371_000);
      const cosLat = Math.cos((markLat * Math.PI) / 180);
      const baseMs = Date.UTC(2026, 6, 8, 18, 0, 0);

      // OUTSIDE approaches M1 from 60m south, enters 18m zone first at s=14 while INSIDE is 24m astern.
      const gpxPts = Array.from({ length: 24 }, (_, s) => {
        const southM = Math.max(4, 60 - s * 3);
        const lat = (markLat - southM * degPerM).toFixed(7);
        const lon = (markLon + (10 * degPerM) / cosLat).toFixed(7);
        const iso = new Date(baseMs + s * 1000).toISOString();
        return `<trkpt lat="${lat}" lon="${lon}"><time>${iso}</time><speed>3.0</speed><accuracy>3.5</accuracy></trkpt>`;
      }).join("\n");
      const outsidePath = path.join(dir, "OUTSIDE.gpx");
      writeFileSync(
        outsidePath,
        `<?xml version="1.0"?><gpx version="1.1"><trk><trkseg>${gpxPts}</trkseg></trk></gpx>`,
      );

      // INSIDE trails 24m astern at s=14, then barges inside late at s=20.
      const csvLines = ["timestamp,lat,lon,sog_mps,accuracy_m"];
      for (let s = 0; s < 24; s += 1) {
        const southM = s <= 14 ? 84 - s * 3 : Math.max(4, 42 - (s - 14) * 6.5);
        const lat = (markLat - southM * degPerM).toFixed(7);
        const lon = markLon.toFixed(7);
        csvLines.push(`${new Date(baseMs + s * 1000).toISOString()},${lat},${lon},3.0,3.5`);
      }
      const insidePath = path.join(dir, "INSIDE.csv");
      writeFileSync(insidePath, csvLines.join("\n"));

      // Binary FIT track with compressed timestamp header.
      const fitEpochSec = Math.floor((baseMs - Date.UTC(1989, 11, 31)) / 1000);
      const semiScale = 2 ** 31 / 180;
      const latSemi = Math.round(markLat * semiScale);
      const lonSemi = Math.round(markLon * semiScale);
      const body = new Uint8Array(1 + 5 + 3 * 3 + (1 + 5 + 2 * 3) + 1 + 12 + 1 + 8);
      const bv = new DataView(body.buffer);
      let p = 0;
      bv.setUint8(p++, 0x40);
      bv.setUint8(p++, 0);
      bv.setUint8(p++, 0);
      bv.setUint16(p, 20, true);
      p += 2;
      bv.setUint8(p++, 3);
      for (const [fn, sz, bt] of [
        [253, 4, 0x86],
        [0, 4, 0x85],
        [1, 4, 0x85],
      ] as const) {
        bv.setUint8(p++, fn);
        bv.setUint8(p++, sz);
        bv.setUint8(p++, bt);
      }
      bv.setUint8(p++, 0x41);
      bv.setUint8(p++, 0);
      bv.setUint8(p++, 0);
      bv.setUint16(p, 20, true);
      p += 2;
      bv.setUint8(p++, 2);
      for (const [fn, sz, bt] of [
        [0, 4, 0x85],
        [1, 4, 0x85],
      ] as const) {
        bv.setUint8(p++, fn);
        bv.setUint8(p++, sz);
        bv.setUint8(p++, bt);
      }
      bv.setUint8(p++, 0x00);
      bv.setUint32(p, fitEpochSec, true);
      p += 4;
      bv.setInt32(p, latSemi, true);
      p += 4;
      bv.setInt32(p, lonSemi, true);
      p += 4;
      bv.setUint8(p++, 0x80 | (1 << 5) | ((fitEpochSec + 2) & 0x1f));
      bv.setInt32(p, latSemi, true);
      p += 4;
      bv.setInt32(p, lonSemi, true);
      p += 4;
      const fitPath = path.join(dir, "FITBOAT.fit");
      const fitBytes = new Uint8Array(14 + p);
      const hv = new DataView(fitBytes.buffer);
      hv.setUint8(0, 14);
      hv.setUint8(1, 0x20);
      hv.setUint32(4, p, true);
      fitBytes.set([0x2e, 0x46, 0x49, 0x54], 8);
      fitBytes.set(body.subarray(0, p), 14);
      writeFileSync(fitPath, fitBytes);

      const res = runCli([
        "analyze",
        "--course",
        coursePath,
        "--handicaps",
        handicapsPath,
        "--gun",
        "18:00:00",
        "--protest",
        "INSIDE,OUTSIDE",
        "--mark",
        "M1",
        "--at",
        "20",
        "--json",
        outsidePath,
        insidePath,
        fitPath,
      ]);
      expect(res.exitCode).toBe(0);
      expect(res.stderr).toBe("");
      const data = JSON.parse(res.stdout) as {
        isSynthetic: boolean;
        courseSource: string;
        course: { name: string };
        race: { raceStartSource: string; boatCount: number };
        tracks: { boatId: string; keptPoints: number }[];
        protest: {
          markId: string;
          verdict: string;
          firstToZoneBoatId: string | null;
          firstToZoneStatus: string;
          rule18Basis: string;
          markRoomEntitledBoatId: string | null;
          zoneRadiusM: number;
        };
      };
      expect(data.isSynthetic).toBe(false);
      expect(data.courseSource).toBe("custom");
      expect(data.course.name).toBe("Custom Club Night");
      expect(data.race.raceStartSource).toBe("explicit");
      expect(data.race.boatCount).toBe(3);
      expect(data.tracks.find((t) => t.boatId === "FITBOAT")?.keptPoints).toBe(2);
      expect(data.protest).toMatchObject({
        markId: "M1",
        verdict: "clear_astern",
        firstToZoneBoatId: "OUTSIDE",
        firstToZoneStatus: "outside_first",
        rule18Basis: "18.2(a)(2)",
        markRoomEntitledBoatId: "OUTSIDE",
      });
      expect(data.protest.zoneRadiusM).toBeCloseTo(18.0, 1);

      // Invalid gun time fails cleanly with exit code 2 on stderr and empty stdout.
      const badGun = runCli([
        "analyze",
        "--course",
        coursePath,
        "--gun",
        "18:60:00",
        "--json",
        outsidePath,
      ]);
      expect(badGun.exitCode).toBe(2);
      expect(badGun.stdout).toBe("");
      expect(badGun.stderr).toMatch(/invalid utc time/i);

      // Explicit --protest returning indeterminate_within_gps_error exits with code 3 while emitting valid JSON.
      const indet = runCli([
        "analyze",
        "--demo",
        "24",
        "--protest",
        "GBR 4512,IRL 1720",
        "--mark",
        "W",
        "--at",
        "408",
        "--json",
      ]);
      expect(indet.exitCode).toBe(3);
      expect(indet.stderr).toBe("");
      expect(JSON.parse(indet.stdout).protest.verdict).toBe("indeterminate_within_gps_error");

      // --demo combined with --course or --handicaps fails cleanly with exit 2.
      expect(runCli(["analyze", "--demo", "--course", coursePath, "--json"]).exitCode).toBe(2);
      expect(runCli(["analyze", "--demo", "--handicaps", handicapsPath, "--json"]).exitCode).toBe(
        2,
      );

      // Missing files exit 1 consistently for both --course and --handicaps; invalid course exits 2.
      expect(
        runCli(["analyze", "--course", path.join(dir, "missing.json"), outsidePath]).exitCode,
      ).toBe(1);
      expect(
        runCli(["analyze", "--handicaps", path.join(dir, "missing.csv"), outsidePath]).exitCode,
      ).toBe(1);
      const badCoursePath = path.join(dir, "bad.csv");
      writeFileSync(badCoursePath, "id,lat,lon\nM1,54 43.20,-5.62\n");
      expect(runCli(["analyze", "--course", badCoursePath, outsidePath]).exitCode).toBe(2);

      // Empty and out-of-area track files are reported in skippedFiles and stderr (never silently dropped).
      const emptyPath = path.join(dir, "EMPTY.gpx");
      writeFileSync(emptyPath, "<gpx></gpx>");
      const elsewherePath = path.join(dir, "ELSEWHERE.csv");
      writeFileSync(elsewherePath, "timestamp,lat,lon\n2026-07-08 18:00:05,-33.859,151.258\n");
      const partial = runCli([
        "analyze",
        "--course",
        coursePath,
        "--json",
        outsidePath,
        emptyPath,
        elsewherePath,
      ]);
      expect(partial.exitCode).toBe(0);
      expect(partial.stderr).toContain("EMPTY.gpx");
      expect(partial.stderr).toContain("ELSEWHERE.csv");
      const partialJson = JSON.parse(partial.stdout) as {
        skippedFiles: { file: string; reason: string }[];
      };
      expect(partialJson.skippedFiles).toEqual([
        { file: "EMPTY.gpx", reason: "empty" },
        { file: "ELSEWHERE.csv", reason: "outside water box or race window" },
      ]);

      // Naive UTC --at timestamp parses deterministically as UTC; out-of-range --at fails with exit 2.
      const naiveAt = runCli([
        "analyze",
        "--course",
        coursePath,
        "--handicaps",
        handicapsPath,
        "--gun",
        "18:00:00",
        "--protest",
        "INSIDE,OUTSIDE",
        "--mark",
        "M1",
        "--at",
        "2026-07-08 18:00:20",
        "--json",
        outsidePath,
        insidePath,
      ]);
      expect(naiveAt.exitCode).toBe(0);
      expect(JSON.parse(naiveAt.stdout).protest.evaluatedAtIso).toBe("2026-07-08T18:00:20.000Z");

      const oobAt = runCli([
        "analyze",
        "--course",
        coursePath,
        "--protest",
        "INSIDE,OUTSIDE",
        "--mark",
        "M1",
        "--at",
        "2026-07-08T22:00:00Z",
        "--json",
        outsidePath,
        insidePath,
      ]);
      expect(oobAt.exitCode).toBe(2);
      expect(oobAt.stdout).toBe("");
      expect(oobAt.stderr).toMatch(/outside the analyzed race window/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
