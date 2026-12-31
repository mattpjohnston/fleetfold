import type { HandicapEntry, SailingCourse } from "../lib/sailingEngine";
import {
  clipAndSanitizeTrack,
  type RawTrackPoint,
  type SanitizedTrack,
} from "../lib/trackParsers";

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const ORIGIN_LAT = 54.713;
const ORIGIN_LON = -5.805;

function enuToWgs84(
  xEastM: number,
  zSouthM: number,
): { lat: number; lon: number } {
  const northM = -zSouthM;
  const lat = ORIGIN_LAT + (northM / EARTH_RADIUS_M) * (180 / Math.PI);
  const lon =
    ORIGIN_LON +
    (xEastM / (EARTH_RADIUS_M * Math.cos(ORIGIN_LAT * DEG_TO_RAD))) *
      (180 / Math.PI);
  return { lat, lon };
}

// Simplified Carrickfergus / Belfast Lough northern shoreline polygon (non-navigational).
const SHORELINE_ENU: [number, number][] = [
  [-1400, -520],
  [-980, -490],
  [-620, -450],
  [-300, -390],
  [-60, -340],
  [200, -360],
  [540, -420],
  [920, -470],
  [1360, -510],
  [1450, -900],
  [-1450, -900],
];

const MARK_WINDWARD = enuToWgs84(80, 1180);
const MARK_WING = enuToWgs84(480, 740);
const MARK_LEEWARD = enuToWgs84(40, 280);
const START_PIN = enuToWgs84(-65, 290);
const START_COMM = enuToWgs84(95, 270);

export const CARRICKFERGUS_COURSE: SailingCourse = {
  name: "Carrickfergus Wednesday Night · Belfast Lough (Synthetic Demo)",
  origin: { lat: ORIGIN_LAT, lon: ORIGIN_LON },
  startLine: [START_PIN, START_COMM],
  marks: [
    {
      id: "W",
      label: "Mark 1 (Windward)",
      lat: MARK_WINDWARD.lat,
      lon: MARK_WINDWARD.lon,
      roundingSide: "port",
    },
    {
      id: "G",
      label: "Mark 2 (Wing)",
      lat: MARK_WING.lat,
      lon: MARK_WING.lon,
      roundingSide: "port",
    },
    {
      id: "L",
      label: "Mark 3 (Leeward)",
      lat: MARK_LEEWARD.lat,
      lon: MARK_LEEWARD.lon,
      roundingSide: "port",
    },
  ],
  roundingSequence: ["W", "G", "L", "W", "L"],
  shorelinePolygons: [SHORELINE_ENU.map(([x, z]) => enuToWgs84(x, z))],
  chartAttribution: "OSM coastline geometry · ODbL · NOT FOR NAVIGATION",
};

const DEMO_START_MS = Date.UTC(2026, 6, 8, 18, 0, 0);

function pseudoRand(seed: number): number {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
}

const DINGHY_CLASSES = [
  { name: "ILCA 7", rating: 1102, len: 4.2, speed: 3.1 },
  { name: "RS Aero 7", rating: 1061, len: 4.0, speed: 3.35 },
  { name: "GP14", rating: 1138, len: 4.3, speed: 2.95 },
  { name: "Flying Fifteen", rating: 1024, len: 6.1, speed: 3.55 },
] as const;

const CRUISER_CLASSES = [
  { name: "BLYC Class 1", rating: 0.992, len: 10.1, speed: 3.65 },
  { name: "BLYC Class 2", rating: 0.945, len: 8.8, speed: 3.4 },
  { name: "BLYC Class 3", rating: 0.892, len: 7.9, speed: 3.15 },
] as const;

interface Waypoint {
  x: number;
  z: number;
}

const WAYPOINTS: Waypoint[] = [
  { x: 15, z: 280 }, // Start
  { x: 80, z: 1180 }, // W1
  { x: 480, z: 740 }, // G1
  { x: 40, z: 280 }, // L1
  { x: 80, z: 1180 }, // W2
  { x: 40, z: 280 }, // Finish (L2)
];

function buildBoatTrack(
  boatIdx: number,
  boatId: string,
  baseSpeedMps: number,
  totalBoats: number,
): RawTrackPoint[] {
  const pts: RawTrackPoint[] = [];
  const durationS = 2040; // ~34 minutes
  const speedScale = 0.88 + ((boatIdx % 9) / 8) * 0.24;
  const effSpeed = baseSpeedMps * speedScale;
  const laneFrac =
    (boatIdx % Math.max(2, Math.ceil(totalBoats / 3))) /
    Math.max(2, Math.ceil(totalBoats / 3));
  const splitGroup = boatIdx % 2 === 0 ? 1 : -1;

  // Deterministic leg lengths matching waypoints
  const legLengths = WAYPOINTS.slice(1).map((wp, i) =>
    Math.hypot(wp.x - WAYPOINTS[i]!.x, wp.z - WAYPOINTS[i]!.z),
  );
  // Upwind legs (0 and 3) tack back and forth at ~43° to TWD (18° right shift on leg 3!)
  const legMultipliers = [1.34, 1.0, 1.0, 1.34, 1.0];
  const legDurations = legLengths.map(
    (len, i) => (len * legMultipliers[i]!) / effSpeed,
  );
  const cumLegS: number[] = [0];
  for (const d of legDurations) cumLegS.push(cumLegS[cumLegS.length - 1]! + d);

  const isIncidentPair = boatId === "GBR 4512" || boatId === "IRL 1720";
  const hasWatchDropout = boatId === "GBR 4512";

  for (let s = 0; s <= durationS; s += 2) {
    // Deliberate 12-second watch dropout on GBR 4512 mid-downwind so UI shows honest gap handling
    if (hasWatchDropout && s >= 780 && s <= 792) continue;

    let legIdx = 0;
    while (legIdx < legDurations.length - 1 && s >= cumLegS[legIdx + 1]!)
      legIdx += 1;
    const legStart = cumLegS[legIdx]!;
    const legFrac = Math.max(
      0,
      Math.min(1, (s - legStart) / Math.max(1, legDurations[legIdx]!)),
    );

    const a = WAYPOINTS[legIdx]!;
    const b = WAYPOINTS[legIdx + 1]!;
    let x = a.x + (b.x - a.x) * legFrac;
    let z = a.z + (b.z - a.z) * legFrac;

    // Realistic zig-zag beating on upwind legs (leg 0 = Beat 1, leg 3 = Beat 2 with +18° right shift)
    if (legIdx === 0 || legIdx === 3) {
      const shiftRad = legIdx === 3 ? 18 * DEG_TO_RAD : 0;
      const dx = b.x - a.x;
      const dz = b.z - a.z;
      const segLen = Math.hypot(dx, dz) || 1;
      const ux =
        (dx / segLen) * Math.cos(shiftRad) - (dz / segLen) * Math.sin(shiftRad);
      const uz =
        (dx / segLen) * Math.sin(shiftRad) + (dz / segLen) * Math.cos(shiftRad);
      const px = -uz;
      const pz = ux;
      const tackAmp = 140 + laneFrac * 180;
      const wave = legFrac < 0.5 ? legFrac * 2 : (1 - legFrac) * 2;
      x += px * wave * tackAmp * splitGroup;
      z += pz * wave * tackAmp * splitGroup;
    }

    // Pull GBR 4512 and IRL 1720 close together at Windward Mark 1 for the advisory Protest Room incident
    if (isIncidentPair && legIdx === 0 && legFrac > 0.85) {
      const sideOffset = boatId === "GBR 4512" ? 4.5 : -1.5;
      x = 80 + sideOffset;
      z = 1180 - (1 - legFrac) * 140;
    }

    // Realistic consumer watch 3.5 to 4.8 m horizontal GPS noise
    const jitterAngle = pseudoRand(boatIdx * 997 + s) * Math.PI * 2;
    const jitterM = pseudoRand(boatIdx * 313 + s * 7) * 3.2;
    x += Math.cos(jitterAngle) * jitterM;
    z += Math.sin(jitterAngle) * jitterM;

    const geo = enuToWgs84(x, z);
    pts.push({
      boatId,
      timestampMs: DEMO_START_MS + s * 1000,
      lat: geo.lat,
      lon: geo.lon,
      sogMps: effSpeed,
      cogDeg: null,
      reportedAccuracyM: 3.6 + pseudoRand(boatIdx * 101 + s) * 1.2,
      hdop: null,
    });
  }
  return pts;
}

export interface SyntheticFleetFixture {
  course: SailingCourse;
  handicaps: HandicapEntry[];
  tracks: SanitizedTrack[];
  incidentTimestampMs: number;
}

export function generateSyntheticFleet(
  boatCount: 24 | 60 = 24,
): SyntheticFleetFixture {
  const handicaps: HandicapEntry[] = [];
  const tracks: SanitizedTrack[] = [];
  const bounds = {
    minLat: 54.69,
    maxLat: 54.73,
    minLon: -5.85,
    maxLon: -5.76,
    startMs: DEMO_START_MS,
    finishMs: DEMO_START_MS + 2_200_000,
  };

  for (let i = 0; i < boatCount; i += 1) {
    const isDinghy = i < Math.floor(boatCount / 2);
    let boatId: string;
    if (i === 0) boatId = "GBR 4512";
    else if (i === 1) boatId = "IRL 1720";
    else boatId = isDinghy ? `GBR ${4520 + i}` : `IRL ${1800 + i}`;

    if (isDinghy) {
      const cls = DINGHY_CLASSES[i % DINGHY_CLASSES.length]!;
      handicaps.push({
        boatId,
        boatName: `${cls.name} #${i + 1}`,
        fleetClass: cls.name,
        scheme: "py",
        rating: cls.rating,
        hullLengthM: cls.len,
      });
      tracks.push(
        clipAndSanitizeTrack(
          buildBoatTrack(i, boatId, cls.speed, boatCount),
          bounds,
          boatId,
        ),
      );
    } else {
      const cls = CRUISER_CLASSES[i % CRUISER_CLASSES.length]!;
      handicaps.push({
        boatId,
        boatName: `Lough Cruiser ${i + 1}`,
        fleetClass: cls.name,
        scheme: "tcc",
        rating: cls.rating,
        hullLengthM: cls.len,
      });
      tracks.push(
        clipAndSanitizeTrack(
          buildBoatTrack(i, boatId, cls.speed, boatCount),
          bounds,
          boatId,
        ),
      );
    }
  }

  return {
    course: CARRICKFERGUS_COURSE,
    handicaps,
    tracks,
    incidentTimestampMs: DEMO_START_MS + 408_000,
  };
}
