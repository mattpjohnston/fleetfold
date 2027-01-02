# FleetFold

Browser-first post-race 3D sailboat fleet replay, clubhouse bar-TV display, upwind wind-shift reconstruction, and advisory protest-room tool for 20 to 60 boats. Built as a standalone static web application with zero server dependency and zero coupling to RaceFold.

## Scope

- **Post-race GPX and FIT track ingest.** Runs entirely in the browser. Reads GPX XML and binary Garmin/Apple Watch FIT `record` messages (including compressed-timestamp records), automatically geofence-clips tracks to the race box and `[start - 10 min, finish + 10 min]` window, and drops biometric fields (heart rate, cadence, power).
- **3D open-water replay and clubhouse Bar-TV mode.** Renders up to 60 boats over Carrickfergus / Belfast Lough shoreline geometry (`OSM coastline geometry · ODbL · NOT FOR NAVIGATION`), buoy marks, wake trails colored by tack, and corrected club handicap standings (Portsmouth Yardstick and Cruiser/BLYC TCC loaded from club CSV / Sailwave CSV exports) at every mark rounding.
- **Fleet-derived wind shifts.** Filters stationary GPS jitter and estimates true wind direction from median port and starboard upwind tack bisectors inside 60-second windows, abstaining whenever fewer than 3 boats beat on either tack.
- **Post-race advisory Protest Room.** Enforces World Sailing RRS Rule 41 (ashore, post-race only). Sizes the 3-hull-length mark-room zone from the boat nearer the selected mark, evaluates RRS 2025–2028 Rule 18.2(a)(1)–(2) first-to-zone overlap, renders honest `3.5 to 5.0 m` GPS uncertainty rings, and emits `INDETERMINATE (WITHIN GPS ERROR)` whenever rings overlap or zone entry is within GPS error.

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
