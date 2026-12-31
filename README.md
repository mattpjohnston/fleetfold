# FleetFold

Browser-first post-race 3D sailboat fleet replay, clubhouse bar-TV display, upwind wind-shift reconstruction, and advisory protest-room tool for 20 to 60 boats. Built as a standalone static web application with zero server dependency and zero coupling to RaceFold.

## Scope

- **Post-race GPX and FIT track ingest.** Runs entirely in the browser. Reads GPX XML and binary Garmin/Apple Watch FIT `record` messages, automatically geofence-clips tracks to the race box and `[start - 10 min, finish + 10 min]` window, and drops biometric fields (heart rate, cadence, power).
- **3D open-water replay and clubhouse Bar-TV mode.** Renders up to 60 boats over Carrickfergus / Belfast Lough shoreline geometry (`OSM coastline geometry · ODbL · NOT FOR NAVIGATION`), buoy marks, wake trails colored by tack, and corrected club handicap standings (Portsmouth Yardstick and Cruiser/BLYC TCC) at every mark rounding.
- **Fleet-derived wind shifts.** Estimates true wind direction from median port and starboard upwind tack bisectors inside 60-second windows, abstaining whenever fewer than 3 boats beat on either tack.
- **Post-race advisory Protest Room.** Enforces World Sailing RRS Rule 41 (ashore, post-race only). Renders honest `3.5 to 5.0 m` GPS uncertainty rings inside the 3-boat-length mark-room zone and emits `INDETERMINATE (WITHIN GPS ERROR)` whenever rings overlap.
- **45-second vertical recap export.** Captures a scripted `9:16` (`720x1280`) highlight clip client-side via `canvas.captureStream(30)` and `MediaRecorder` (`video/mp4` when supported, falling back to `video/webm`).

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
