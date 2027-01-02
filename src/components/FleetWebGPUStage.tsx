import * as stylex from "@stylexjs/stylex";
import { createEffect, createSignal, onSettled } from "solid-js";
import type { FleetRaceAnalysis, MarkRoomVerdict, SailingCourse } from "../lib/sailingEngine";
import { projectWgs84ToEnu } from "../lib/sailingEngine";
import type {
  Group as ThreeGroup,
  Line as ThreeLine,
  LineBasicMaterial as ThreeLineBasicMaterial,
  Mesh as ThreeMesh,
  MeshStandardMaterial as ThreeMeshStandardMaterial,
} from "../lib/fleetThree";
import { tokens } from "../styles/tokens.stylex";

export interface FleetWebGPUStageProps {
  course: SailingCourse;
  analysis: FleetRaceAnalysis;
  sampleIndex: number;
  mode: "replay" | "bartv" | "protest";
  isLightTheme: boolean;
  showGpsRings: boolean;
  verdict: MarkRoomVerdict | null;
}

const WORLD_SCALE = 0.022;
const MAX_BOATS = 60;
const TRAIL_STEPS = 12;

const s = stylex.create({
  wrapper: {
    position: "relative",
    width: "100%",
    height: "clamp(420px, calc(100vh - 230px), 520px)",
    overflow: "hidden",
    backgroundColor: "#061018",
    borderRadius: "12px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.borderSubtle,
  },
  wrapperLight: {
    backgroundColor: "#dbeafe",
  },
  wrapperTv: {
    height: "68vh",
    minHeight: "520px",
  },
  canvas: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block",
    touchAction: "none",
    cursor: "grab",
  },
  hud: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    display: "block",
    pointerEvents: "none",
  },
  zoomRow: {
    position: "absolute",
    top: "12px",
    right: "12px",
    display: "flex",
    gap: "6px",
    zIndex: 4,
  },
  zoomBtn: {
    width: "28px",
    height: "28px",
    borderRadius: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.borderStrong,
    backgroundColor: "rgba(6, 16, 24, 0.85)",
    color: "#eef5fa",
    fontFamily: "var(--font-mono)",
    fontSize: "14px",
    fontWeight: 700,
    cursor: "pointer",
  },
});

function tackColor(tack: string, dropout: boolean): string {
  if (dropout) return "#f5a623";
  if (tack === "port") return "#ff5c72";
  if (tack === "starboard") return "#10d491";
  return "#38bdf8";
}

function courseBoundsEnu(course: SailingCourse): {
  center: { x: number; z: number };
  spanM: number;
} {
  const pts = [...course.startLine, ...course.marks].map((p) =>
    projectWgs84ToEnu(p.lat, p.lon, course.origin.lat, course.origin.lon),
  );
  if (pts.length === 0) return { center: { x: 0, z: 0 }, spanM: 1200 };
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return {
    center: { x: (minX + maxX) * 0.5, z: (minZ + maxZ) * 0.5 },
    spanM: Math.max(400, Math.hypot(maxX - minX, maxZ - minZ)),
  };
}

function toStage(
  xM: number,
  zM: number,
  center: { x: number; z: number },
): { x: number; z: number } {
  return {
    x: (xM - center.x) * WORLD_SCALE,
    z: (zM - center.z) * WORLD_SCALE,
  };
}

export function FleetWebGPUStage(props: FleetWebGPUStageProps) {
  let glCanvasRef: HTMLCanvasElement | undefined;
  let hudCanvasRef: HTMLCanvasElement | undefined;
  const [stageRenderer, setStageRenderer] = createSignal<
    "initializing" | "webgpu" | "webgl2" | "canvas2d"
  >("initializing");
  const [stageReady, setStageReady] = createSignal(false);

  let yaw = -0.28;
  let pitch = 0.76;
  let zoom = 1.0;
  let redraw: (() => void) | null = null;

  onSettled(() => {
    const glCanvas = glCanvasRef;
    const hudCanvas = hudCanvasRef;
    if (!glCanvas || !hudCanvas) return;

    let disposed = false;
    let rafId = 0;
    let dragging = false;
    let lastPtr: { x: number; y: number } | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let activeDestroy: (() => void) | null = null;
    let activeRedraw: (() => void) | null = null;
    const reducedMotionQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    let reducedMotion = Boolean(reducedMotionQuery?.matches);

    const refreshHudAfterFonts = () => {
      if (typeof document === "undefined" || !("fonts" in document)) return;
      const fonts = document.fonts;
      if (!fonts) return;
      const loads =
        typeof fonts.load === "function"
          ? Promise.allSettled([
              fonts.load("500 11px 'Paper Mono'"),
              fonts.load("600 11px 'Paper Mono'"),
            ])
          : Promise.resolve();
      void loads
        .then(() => fonts.ready)
        .then(() => {
          if (!disposed) activeRedraw?.();
        })
        .catch(() => {});
    };

    const readLatest = () => ({
      course: props.course,
      analysis: props.analysis,
      sampleIndex: props.sampleIndex,
      mode: props.mode,
      isLight: props.isLightTheme,
      showGpsRings: props.showGpsRings,
      verdict: props.verdict,
    });

    const setupFallback2D = () => {
      setStageRenderer("canvas2d");
      setStageReady(true);
      const ctx = hudCanvas.getContext("2d");
      if (!ctx) return;
      const draw2D = () => {
        const cur = readLatest();
        const rect = hudCanvas.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const tw = Math.round(rect.width * dpr);
        const th = Math.round(rect.height * dpr);
        if (hudCanvas.width !== tw || hudCanvas.height !== th) {
          hudCanvas.width = tw;
          hudCanvas.height = th;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const w = rect.width;
        const h = rect.height;
        ctx.fillStyle = cur.isLight ? "#dbeafe" : "#061018";
        ctx.fillRect(0, 0, w, h);

        const courseBounds = courseBoundsEnu(cur.course);
        const centerEnu =
          cur.mode === "protest" && cur.verdict
            ? (() => {
                const mk =
                  cur.course.marks.find((m) => m.id === cur.verdict?.markId) ??
                  cur.course.marks[0]!;
                return projectWgs84ToEnu(
                  mk.lat,
                  mk.lon,
                  cur.course.origin.lat,
                  cur.course.origin.lon,
                );
              })()
            : courseBounds.center;
        const viewSpan = cur.mode === "protest" ? 120 : Math.max(1200, courseBounds.spanM * 1.4);
        const scale = (Math.min(w, h) / viewSpan) * zoom;
        const proj = (xM: number, zM: number) => ({
          x: w * 0.5 + (xM - centerEnu.x) * scale,
          y: h * 0.5 + (zM - centerEnu.z) * scale,
        });

        // Shoreline polygons
        ctx.fillStyle = cur.isLight ? "#94a3b8" : "#163042";
        for (const poly of cur.course.shorelinePolygons) {
          ctx.beginPath();
          poly.forEach((g, idx) => {
            const e = projectWgs84ToEnu(g.lat, g.lon, cur.course.origin.lat, cur.course.origin.lon);
            const q = proj(e.x, e.z);
            if (idx === 0) ctx.moveTo(q.x, q.y);
            else ctx.lineTo(q.x, q.y);
          });
          ctx.closePath();
          ctx.fill();
        }

        // Marks
        for (const m of cur.course.marks) {
          const e = projectWgs84ToEnu(m.lat, m.lon, cur.course.origin.lat, cur.course.origin.lon);
          const q = proj(e.x, e.z);
          ctx.beginPath();
          ctx.arc(q.x, q.y, 5, 0, Math.PI * 2);
          ctx.fillStyle = "#f5a623";
          ctx.fill();
        }

        // Boats
        const boatIds = Object.keys(cur.analysis.boatSamplesById).slice(0, MAX_BOATS);
        for (const id of boatIds) {
          const sample = cur.analysis.boatSamplesById[id]?.[cur.sampleIndex];
          if (!sample) continue;
          const q = proj(sample.x, sample.z);
          if (cur.showGpsRings) {
            ctx.beginPath();
            ctx.arc(q.x, q.y, Math.max(4, sample.gpsErrorM * scale), 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(56, 189, 248, 0.55)";
            ctx.lineWidth = 1.2;
            ctx.stroke();
          }
          ctx.beginPath();
          ctx.arc(q.x, q.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = tackColor(sample.tack, sample.isDropout);
          ctx.fill();
        }

        ctx.fillStyle = cur.isLight ? "#0b1622" : "#eef5fa";
        ctx.font = "500 11px 'Paper Mono', ui-monospace, monospace";
        ctx.fillText(cur.course.chartAttribution, 12, h - 12);
      };
      activeRedraw = draw2D;
      redraw = draw2D;
      draw2D();
      refreshHudAfterFonts();
      resizeObserver = new ResizeObserver(() => activeRedraw?.());
      resizeObserver.observe(hudCanvas);
    };

    const init = async () => {
      try {
        const {
          ACESFilmicToneMapping,
          BufferAttribute,
          BufferGeometry,
          Color,
          CylinderGeometry,
          DirectionalLight,
          DoubleSide,
          ExtrudeGeometry,
          FogExp2,
          Group,
          HemisphereLight,
          Line,
          LineBasicMaterial,
          Mesh,
          MeshBasicMaterial,
          MeshStandardMaterial,
          PerspectiveCamera,
          RingGeometry,
          Scene,
          Shape,
          Vector3,
          WebGPURenderer,
        } = await import("../lib/fleetThree");
        if (disposed) return;

        const renderer = new WebGPURenderer({
          canvas: glCanvas,
          antialias: true,
          alpha: false,
        });
        renderer.toneMapping = ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.05;
        await renderer.init();
        if (disposed) {
          renderer.dispose();
          return;
        }

        const cur0 = readLatest();
        const scene = new Scene();
        scene.background = new Color(cur0.isLight ? "#dbeafe" : "#061018");
        scene.fog = new FogExp2(cur0.isLight ? "#dbeafe" : "#061018", 0.011);
        const camera = new PerspectiveCamera(40, 16 / 9, 0.2, 180);

        scene.add(new HemisphereLight("#dbeafe", "#071826", 1.35));
        const keyLight = new DirectionalLight("#ffffff", 1.8);
        keyLight.position.set(16, 28, 12);
        scene.add(keyLight);

        // Water grid lines
        const gridGroup = new Group();
        scene.add(gridGroup);
        for (let i = -24; i <= 24; i += 4) {
          const g1 = new BufferGeometry().setFromPoints([
            new Vector3(i, 0, -24),
            new Vector3(i, 0, 24),
          ]);
          const g2 = new BufferGeometry().setFromPoints([
            new Vector3(-24, 0, i),
            new Vector3(24, 0, i),
          ]);
          const lm = new LineBasicMaterial({
            color: "#123047",
            transparent: true,
            opacity: 0.45,
          });
          gridGroup.add(new Line(g1, lm));
          gridGroup.add(new Line(g2, lm));
        }

        // Shoreline polygons (non-navigational OSM geometry) & buoys rebuilt whenever props.course changes.
        const shoreGroup = new Group();
        scene.add(shoreGroup);
        const shoreMat = new MeshStandardMaterial({
          color: "#1c384a",
          roughness: 0.9,
          metalness: 0.05,
        });
        const marksGroup = new Group();
        scene.add(marksGroup);
        const markGeo = new CylinderGeometry(0.18, 0.22, 0.65, 16);
        const markMat = new MeshStandardMaterial({
          color: "#f5a623",
          emissive: "#b45309",
          emissiveIntensity: 0.4,
        });
        const zoneGeo = new RingGeometry(0.94, 1.0, 48).rotateX(-Math.PI / 2);
        const zoneMat = new MeshBasicMaterial({
          color: "#f5a623",
          side: DoubleSide,
          transparent: true,
          opacity: 0.55,
        });
        let markPoints: { label: string; x: number; z: number }[] = [];
        let zoneMeshes: ThreeMesh[] = [];
        let builtCourse: SailingCourse | null = null;
        let builtCenter = { x: 0, z: 0 };
        let builtSpanM = 1200;

        const disposeShoreGeos = () => {
          for (const child of shoreGroup.children) {
            const mesh = child as ThreeMesh;
            mesh.geometry?.dispose();
          }
          shoreGroup.clear();
        };

        const rebuildCourseScene = (course: SailingCourse) => {
          disposeShoreGeos();
          marksGroup.clear();
          markPoints = [];
          zoneMeshes = [];
          const bounds = courseBoundsEnu(course);
          builtCenter = bounds.center;
          builtSpanM = bounds.spanM;
          builtCourse = course;

          for (const poly of course.shorelinePolygons) {
            const shape = new Shape();
            poly.forEach((g, idx) => {
              const e = projectWgs84ToEnu(g.lat, g.lon, course.origin.lat, course.origin.lon);
              const p = toStage(e.x, e.z, builtCenter);
              if (idx === 0) shape.moveTo(p.x, -p.z);
              else shape.lineTo(p.x, -p.z);
            });
            shape.closePath();
            const geo = new ExtrudeGeometry(shape, {
              depth: 0.45,
              bevelEnabled: false,
            });
            geo.rotateX(-Math.PI / 2);
            shoreGroup.add(new Mesh(geo, shoreMat));
          }

          for (const m of course.marks) {
            const e = projectWgs84ToEnu(m.lat, m.lon, course.origin.lat, course.origin.lon);
            const p = toStage(e.x, e.z, builtCenter);
            const buoy = new Mesh(markGeo, markMat);
            buoy.position.set(p.x, 0.32, p.z);
            marksGroup.add(buoy);
            const zRing = new Mesh(zoneGeo, zoneMat);
            zRing.position.set(p.x, 0.03, p.z);
            const initZoneR = 15.0 * WORLD_SCALE;
            zRing.scale.set(initZoneR, 1, initZoneR);
            marksGroup.add(zRing);
            zoneMeshes.push(zRing);
            markPoints.push({ label: m.label, x: p.x, z: p.z });
          }
        };
        rebuildCourseScene(cur0.course);

        // 60-boat hull chevron pool + GPS uncertainty rings + wake trails
        const hullShape = new Shape();
        hullShape.moveTo(0, 0.32);
        hullShape.lineTo(0.13, -0.2);
        hullShape.lineTo(0, -0.1);
        hullShape.lineTo(-0.13, -0.2);
        hullShape.closePath();
        const hullGeo = new ExtrudeGeometry(hullShape, {
          depth: 0.08,
          bevelEnabled: false,
        });
        hullGeo.rotateX(Math.PI / 2);
        hullGeo.translate(0, 0.1, 0);
        const errRingGeo = new RingGeometry(0.92, 1.0, 28).rotateX(-Math.PI / 2);

        interface BoatRig {
          group: ThreeGroup;
          hullMesh: ThreeMesh;
          bodyMat: ThreeMeshStandardMaterial;
          ringMesh: ThreeMesh;
          trailLine: ThreeLine;
          trailPos: Float32Array;
          trailMat: ThreeLineBasicMaterial;
        }
        const boatPool: BoatRig[] = [];
        for (let i = 0; i < MAX_BOATS; i += 1) {
          const group = new Group();
          const bodyMat = new MeshStandardMaterial({
            color: "#38bdf8",
            emissive: "#0284c7",
            emissiveIntensity: 0.45,
          });
          const hullMesh = new Mesh(hullGeo, bodyMat);
          group.add(hullMesh);
          const ringMat = new MeshBasicMaterial({
            color: "#38bdf8",
            side: DoubleSide,
            transparent: true,
            opacity: 0.85,
            depthTest: false,
          });
          const ringMesh = new Mesh(errRingGeo, ringMat);
          // Keep GPS error ring at hull/water height; depthTest=false and renderOrder=5 prevent occlusion.
          ringMesh.position.y = 0.025;
          ringMesh.renderOrder = 5;
          ringMesh.visible = false;
          group.add(ringMesh);
          group.visible = false;
          scene.add(group);

          const trailPos = new Float32Array(TRAIL_STEPS * 3);
          const trailGeo = new BufferGeometry();
          trailGeo.setAttribute("position", new BufferAttribute(trailPos, 3));
          const trailMat = new LineBasicMaterial({
            color: "#38bdf8",
            transparent: true,
            opacity: 0.5,
          });
          const trailLine = new Line(trailGeo, trailMat);
          trailLine.visible = false;
          scene.add(trailLine);
          boatPool.push({
            group,
            hullMesh,
            bodyMat,
            ringMesh,
            trailLine,
            trailPos,
            trailMat,
          });
        }

        const backend = renderer.backend as { isWebGPUBackend?: boolean };
        setStageRenderer(backend.isWebGPUBackend === true ? "webgpu" : "webgl2");
        setStageReady(true);

        let initialized = false;
        const resize = () => {
          if (disposed) return;
          const rect = glCanvas.getBoundingClientRect();
          if (!rect.width || !rect.height) return;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          renderer.setPixelRatio(dpr);
          renderer.setSize(rect.width, rect.height, false);
          camera.aspect = rect.width / rect.height;
          camera.updateProjectionMatrix();
          hudCanvas.width = Math.round(rect.width * dpr);
          hudCanvas.height = Math.round(rect.height * dpr);
          // Setting canvas size clears both WebGL and 2D buffers; repaint immediately even if rAF is queued.
          if (initialized) renderNow();
        };
        resize();
        resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(glCanvas);

        const scratch = new Vector3();

        const renderNow = () => {
          // Cancel any queued frame before repainting so resize never spawns duplicate Bar-TV loops.
          if (rafId !== 0) {
            cancelAnimationFrame(rafId);
            rafId = 0;
          }
          if (disposed) return;
          const cur = readLatest();
          if (cur.course !== builtCourse) {
            rebuildCourseScene(cur.course);
          }
          const baseDist = Math.max(36, builtSpanM * WORLD_SCALE * 1.45);
          const desiredFar = Math.max(180, baseDist * 6);
          if (camera.far !== desiredFar) {
            camera.far = desiredFar;
            camera.updateProjectionMatrix();
          }
          gridGroup.scale.setScalar(Math.max(1, builtSpanM / 1200));
          const fogDensity = Math.min(0.011, 0.4 / Math.max(36, baseDist));
          scene.background = new Color(cur.isLight ? "#dbeafe" : "#061018");
          scene.fog = new FogExp2(cur.isLight ? "#dbeafe" : "#061018", fogDensity);

          let lookX = 0;
          let lookZ = 0;
          let dist = (cur.mode === "bartv" ? baseDist * 0.9 : baseDist) / zoom;
          if (cur.mode === "protest" && cur.verdict) {
            const m =
              cur.course.marks.find((mk) => mk.id === cur.verdict?.markId) ?? cur.course.marks[0]!;
            const me = projectWgs84ToEnu(
              m.lat,
              m.lon,
              cur.course.origin.lat,
              cur.course.origin.lon,
            );
            const mp = toStage(me.x, me.z, builtCenter);
            lookX = mp.x;
            lookZ = mp.z;
            dist = 7.5 / zoom;
          }

          camera.position.set(
            lookX + Math.sin(yaw) * Math.cos(pitch) * dist,
            Math.max(4, Math.sin(pitch) * dist),
            lookZ + Math.cos(yaw) * Math.cos(pitch) * dist,
          );
          camera.lookAt(lookX, 0.2, lookZ);
          camera.updateMatrixWorld();

          const boatIds = Object.keys(cur.analysis.boatSamplesById).slice(0, MAX_BOATS);
          const labels: {
            x: number;
            y: number;
            text: string;
            accent: string;
          }[] = [];

          // Scale 3-boat-length mark-room zone rings to exact WORLD_SCALE meters.
          const zoneScale = (cur.verdict?.zoneRadiusM ?? 15.0) * WORLD_SCALE;
          for (const zm of zoneMeshes) zm.scale.set(zoneScale, 1, zoneScale);

          for (let i = 0; i < MAX_BOATS; i += 1) {
            const rig = boatPool[i]!;
            const id = boatIds[i];
            if (!id) {
              rig.group.visible = false;
              rig.trailLine.visible = false;
              continue;
            }
            const arr = cur.analysis.boatSamplesById[id]!;
            const curIdx = Math.max(0, Math.min(arr.length - 1, cur.sampleIndex));
            const sample = arr[curIdx]!;
            const pos = toStage(sample.x, sample.z, builtCenter);
            const col = tackColor(sample.tack, sample.isDropout);
            rig.bodyMat.color.set(col);
            rig.bodyMat.emissive.set(col);
            rig.group.position.set(pos.x, 0.05, pos.z);
            // After rotateX(+pi/2), bow points +Z (South); PI - heading aligns 0° with North (-Z).
            rig.group.rotation.y = Math.PI - (sample.headingDeg * Math.PI) / 180;
            // Scale hulls to physical hullLengthM in Protest Room so 3.5-5m GPS rings stay clear.
            const hullLenM = cur.analysis.boatMetaById[id]?.hullLengthM ?? 5.0;
            rig.hullMesh.scale.setScalar(
              cur.mode === "protest" ? (hullLenM * WORLD_SCALE) / 0.52 : 1.0,
            );
            rig.group.visible = true;

            const showRing = cur.showGpsRings;
            rig.ringMesh.visible = showRing;
            if (showRing) {
              // Exact meter-to-stage scale (no 3.5x visual inflation).
              const rScale = Math.max(0.02, sample.gpsErrorM * WORLD_SCALE);
              rig.ringMesh.scale.set(rScale, 1, rScale);
            }

            for (let t = 0; t < TRAIL_STEPS; t += 1) {
              const ti = Math.max(0, curIdx - t * 4);
              const ts = arr[ti]!;
              const tp = toStage(ts.x, ts.z, builtCenter);
              rig.trailPos[t * 3] = tp.x;
              rig.trailPos[t * 3 + 1] = 0.06;
              rig.trailPos[t * 3 + 2] = tp.z;
            }
            rig.trailMat.color.set(col);
            rig.trailLine.geometry.attributes.position.needsUpdate = true;
            rig.trailLine.visible = !sample.isDropout;

            const isIncidentBoat =
              cur.mode === "protest" &&
              (id === cur.verdict?.insideBoatId || id === cur.verdict?.outsideBoatId);
            if (isIncidentBoat || i < (cur.mode === "bartv" ? 8 : 6)) {
              scratch.set(pos.x, 0.55, pos.z).project(camera);
              if (scratch.z < 1) {
                labels.push({
                  x: (scratch.x * 0.5 + 0.5) * hudCanvas.clientWidth,
                  y: (-scratch.y * 0.5 + 0.5) * hudCanvas.clientHeight,
                  text: sample.isDropout ? `${id} (GAP)` : id,
                  accent: col,
                });
              }
            }
          }

          renderer.render(scene, camera);

          const ctx = hudCanvas.getContext("2d");
          if (ctx) {
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            const hw = hudCanvas.clientWidth;
            const hh = hudCanvas.clientHeight;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, hw, hh);
            ctx.font = "600 11px 'Paper Mono', ui-monospace, monospace";
            ctx.textBaseline = "middle";

            for (const mk of markPoints) {
              scratch.set(mk.x, 0.9, mk.z).project(camera);
              if (scratch.z < 1) {
                const mx = (scratch.x * 0.5 + 0.5) * hw;
                const my = (-scratch.y * 0.5 + 0.5) * hh;
                ctx.fillStyle = "#f5a623";
                ctx.fillText(mk.label, mx - 28, my);
              }
            }

            const placed: { x: number; y: number; w: number; h: number }[] = [];
            for (const lbl of labels) {
              const tw = ctx.measureText(lbl.text).width + 16;
              const th = 20;
              const rx = Math.max(8, Math.min(hw - tw - 8, lbl.x - tw * 0.5));
              const ry = Math.max(8, Math.min(hh - th - 26, lbl.y - th * 0.5));
              if (
                placed.some(
                  (p) =>
                    rx < p.x + p.w + 4 &&
                    rx + tw + 4 > p.x &&
                    ry < p.y + p.h + 4 &&
                    ry + th + 4 > p.y,
                )
              ) {
                continue;
              }
              placed.push({ x: rx, y: ry, w: tw, h: th });
              ctx.fillStyle = cur.isLight ? "rgba(255,255,255,0.9)" : "rgba(6,16,24,0.88)";
              ctx.fillRect(rx, ry, tw, th);
              ctx.fillStyle = lbl.accent;
              ctx.fillRect(rx, ry, 3, th);
              ctx.fillStyle = cur.isLight ? "#0b1622" : "#eef5fa";
              ctx.fillText(lbl.text, rx + 9, ry + th * 0.5);
            }

            ctx.font = "500 11px 'Paper Mono', ui-monospace, monospace";
            ctx.fillStyle = cur.isLight ? "#334155" : "#9db3c6";
            ctx.fillText(
              `${cur.course.chartAttribution}  |  Red = Port tack  |  Green = Starboard tack  |  Cyan = Downwind`,
              12,
              hh - 12,
            );
          }
          if (!reducedMotion && cur.mode === "bartv") {
            rafId = requestAnimationFrame(renderNow);
          }
        };

        initialized = true;
        activeRedraw = () => {
          if (rafId === 0) renderNow();
        };
        redraw = activeRedraw;
        renderNow();
        refreshHudAfterFonts();

        activeDestroy = () => {
          if (rafId !== 0) cancelAnimationFrame(rafId);
          disposeShoreGeos();
          hullGeo.dispose();
          errRingGeo.dispose();
          markGeo.dispose();
          markMat.dispose();
          zoneGeo.dispose();
          zoneMat.dispose();
          shoreMat.dispose();
          renderer.dispose();
        };
      } catch {
        if (!disposed) setupFallback2D();
      }
    };

    const onDown = (ev: PointerEvent) => {
      dragging = true;
      lastPtr = { x: ev.clientX, y: ev.clientY };
      glCanvas.setPointerCapture(ev.pointerId);
    };
    const onMove = (ev: PointerEvent) => {
      if (!dragging || !lastPtr) return;
      yaw += (ev.clientX - lastPtr.x) * 0.008;
      pitch = Math.max(0.28, Math.min(1.48, pitch + (ev.clientY - lastPtr.y) * 0.007));
      lastPtr = { x: ev.clientX, y: ev.clientY };
      activeRedraw?.();
    };
    const onUp = () => {
      dragging = false;
      lastPtr = null;
    };

    glCanvas.addEventListener("pointerdown", onDown);
    glCanvas.addEventListener("pointermove", onMove);
    glCanvas.addEventListener("pointerup", onUp);
    void init();

    return () => {
      disposed = true;
      if (rafId !== 0) cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      glCanvas.removeEventListener("pointerdown", onDown);
      glCanvas.removeEventListener("pointermove", onMove);
      glCanvas.removeEventListener("pointerup", onUp);
      activeDestroy?.();
    };
  });

  createEffect(
    () =>
      [
        props.course,
        props.analysis,
        props.sampleIndex,
        props.mode,
        props.isLightTheme,
        props.showGpsRings,
        props.verdict,
      ] as const,
    () => {
      redraw?.();
    },
  );

  return (
    <div
      data-stage-ready={stageReady() ? "true" : "false"}
      data-stage-renderer={stageRenderer()}
      {...stylex.attrs(
        s.wrapper,
        props.isLightTheme && s.wrapperLight,
        props.mode === "bartv" && s.wrapperTv,
      )}
    >
      <canvas
        ref={(el) => {
          glCanvasRef = el;
        }}
        {...stylex.attrs(s.canvas)}
        aria-label="Interactive 3D FleetFold sailboat replay stage"
      />
      <canvas
        ref={(el) => {
          hudCanvasRef = el;
        }}
        {...stylex.attrs(s.hud)}
      />
      <div {...stylex.attrs(s.zoomRow)}>
        <button
          type="button"
          {...stylex.attrs(s.zoomBtn)}
          title="Zoom in"
          onClick={() => {
            zoom = Math.min(2.4, zoom + 0.2);
            redraw?.();
          }}
        >
          +
        </button>
        <button
          type="button"
          {...stylex.attrs(s.zoomBtn)}
          title="Zoom out"
          onClick={() => {
            zoom = Math.max(0.6, zoom - 0.2);
            redraw?.();
          }}
        >
          -
        </button>
      </div>
    </div>
  );
}
