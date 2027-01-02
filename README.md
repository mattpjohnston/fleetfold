# FleetFold

Browser-first post-race 3D sailboat fleet replay, clubhouse bar-TV display, upwind wind-shift reconstruction, and advisory protest-room tool for 20 to 60 boats. Built as a standalone static web application with zero server dependency and zero coupling to RaceFold.

## Scope

- **Post-race GPX, FIT, and CSV track ingest.** Runs entirely in the browser or headless CLI. Reads GPX XML, binary Garmin/Apple Watch FIT `record` messages (including compressed-timestamp records), and CSV track logs, automatically geofence-clips tracks to the course water box and `[start - 10 min, finish + 10 min]` window, and drops biometric fields (heart rate, cadence, power).
- **Custom club course-mark import.** Import any club's race marks and rounding sequence from JSON or CSV (`NOT FOR NAVIGATION` enforced) so FleetFold works on any harbour or lake, not only the bundled Carrickfergus demo course.
- **3D open-water replay and clubhouse Bar-TV mode.** Renders up to 60 boats over shoreline geometry (`OSM coastline geometry · ODbL · NOT FOR NAVIGATION`), buoy marks, wake trails colored by tack, and corrected club handicap standings (Portsmouth Yardstick and Cruiser/BLYC TCC loaded from club CSV / Sailwave CSV exports) at every mark rounding.
- **Fleet-derived wind shifts.** Filters stationary GPS jitter and estimates true wind direction from median port and starboard upwind tack bisectors inside 60-second windows, abstaining whenever fewer than 3 boats beat on either tack.
- **Post-race advisory Protest Room.** Enforces World Sailing RRS Rule 41 (ashore, post-race only). Sizes the 3-hull-length mark-room zone from the boat nearer the selected mark, evaluates RRS 2025–2028 Rule 18.2(a)(1)–(2) first-to-zone overlap, renders honest `3.5 to 5.0 m` GPS uncertainty rings, and emits `INDETERMINATE (WITHIN GPS ERROR)` whenever rings overlap or zone entry is within GPS error.
- **Headless CLI (`fleetfold analyze --json`).** Deterministic post-race and protest-committee inspection for GPX/FIT/CSV tracks, custom JSON/CSV course marks, and Sailwave CSV handicaps.

## Custom Course Files (JSON or CSV)

Coordinates must be strict WGS84 decimal degrees (`lat` in `[-90, 90]`, `lon` in `[-180, 180]`). Non-decimal formats (such as degrees/minutes or `5.6W`) and out-of-range coordinates are rejected with the offending row or mark index.

- **JSON:** either a mark array or `{ name?, marks: [{ id, label?, lat, lon, roundingSide? }], startLine?: [{ lat, lon }, { lat, lon }], roundingSequence?: string[], shorelinePolygons?: { lat, lon }[][], chartAttribution? }`.
- **CSV:** columns `id` (required), `lat` (required), `lon` (required), plus optional `label`, `side` (`port` | `starboard`), `role` (`mark` | `start_pin` | `start_comm`), `order` (integer rounding order), and `sequence` (e.g. `"W,L,W,L"` or `"W|L|W|L"`).

## Headless CLI

Requires **Node.js `>= 22.18`** (tested on **Node.js 24 LTS**) for native TypeScript execution.

```bash
# Analyze the bundled synthetic demo fleet as structured JSON
pnpm run analyze --demo --json

# Analyze club GPX/FIT/CSV tracks on a custom course with protest-zone evaluation
node ./bin/fleetfold.ts analyze \
  --course course.json \
  --handicaps handicaps.csv \
  --gun 18:00:00 \
  --protest "GBR 4512,IRL 1720" \
  --mark W \
  --json \
  boat1.gpx boat2.fit
```

Exit codes: `0` success / determinate protest verdict, `1` runtime I/O error, `2` usage or validation error, `3` explicit `--protest` verdict is `indeterminate_within_gps_error`. Skipped/empty/out-of-area track files are reported in `skippedFiles` and on `stderr`.

## Checks

```bash
pnpm install
pnpm run format:check
pnpm run lint
pnpm run typecheck
pnpm run knip
pnpm run test
pnpm run build
```

All bundled demo races are explicitly labelled `SYNTHETIC DEMO · NOT OFFICIAL CARRICKFERGUS SC RESULTS`.
