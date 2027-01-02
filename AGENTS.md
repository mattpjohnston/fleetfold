# FleetFold Repository Guide

- Standalone static Solid 2.0 + StyleX + Three.js WebGPU app (`pnpm`, `oxfmt`, `oxlint`, `tsc`, `knip`, `vitest`, `vite`). Zero shared runtime, package, or CI coupling with RaceFold or Rathlin.
- Keep `stylex.attrs(...)` free of local arrow functions and never mix static `class` with `stylex.attrs` on the same element.
- **World Sailing RRS Rule 41 boundary:** Strictly post-race and ashore only. Never add live on-water tactical wind-shift or layline advice streams.
- **Chart and handicap licensing:** Use OpenStreetMap coastline polygons (`ODbL`, attributed) or OSNI OpenData (`OGL v3.0`), always stamped `NOT FOR NAVIGATION`. Never scrape or bundle UKHO Admiralty charts. Load handicaps from club-uploaded CSV files (including Sailwave CSV exports) rather than bundling proprietary rating databases.
- **Privacy boundary:** Geofence-clip uploaded GPX and FIT tracks to the race box and `[start - 10 min, finish + 10 min]`, and discard heart rate, cadence, power, and other biometric FIT fields at parse time.
- **Honesty boundary:** Consumer phone/watch GPS carries at least `3.5 m` horizontal error. Never interpolate across dropouts longer than `5 s` as measured positions, and always return `indeterminate_within_gps_error` when uncertainty rings overlap in the Protest Room.
