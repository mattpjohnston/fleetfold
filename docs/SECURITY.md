# Security and Privacy Model

1. **Client-side only:** Uploaded GPX, FIT, and handicap CSV files stay inside the browser tab. No track data leaves the machine.
2. **Automatic geofence and time-window clipping:** `clipAndSanitizeTrack()` discards coordinates outside the race bounding box and timestamps outside `[start - 10 min, finish + 10 min]` so home driveways and harbour commutes are never held in memory after ingest.
3. **Biometric field stripping:** `parseFitTrack()` and `parseGpxTrack()` extract only timestamp, latitude, longitude, speed over ground, and horizontal GPS accuracy. Heart rate, cadence, power, calories, and altitude/biometric extensions are discarded at parse time.
4. **World Sailing RRS Rule 41 compliance:** FleetFold is strictly post-race and ashore only. Every Protest Room screen displays `POST-RACE ADVISORY ONLY · NOT OFFICIAL RACE COMMITTEE EVIDENCE`.
5. **Chart attribution:** Coastal polygons carry `OSM coastline geometry · ODbL · NOT FOR NAVIGATION`. Do not add UKHO Admiralty chart tiles or scraped raster imagery.
