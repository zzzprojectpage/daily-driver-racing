// Daily Driver Racing — entry point.
// Milestones 1+2: showroom car-select and driving on the test pad.
import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { loadCarsFile, type CarDef, type CarsFile } from "./cars";
import { Showroom } from "./showroom";
import { Testpad } from "./world/testpad";
import { CityMap } from "./world/citymap";
import { loadMapsFile, type DriveWorld, type MapDef } from "./world/types";
import { Minimap, captureTopDown, type MinimapImage } from "./hud/minimap";
import { CAMERA_MODES, Drive, type CameraMode } from "./drive";
import { Hud } from "./hud";
import { Input } from "./inputs";
import { tuning } from "./tuning";
import { loadDriversFile } from "./drivers/types";
import { DriverManager, type DriverRig } from "./drivers/driver";
import { RaceSession, DIFFICULTIES, POLICE_CAR, RACERS, type Difficulty } from "./race/session";
import { TrafficSession } from "./race/traffic";
import { TouchControls } from "./touch";
import { beginMirrorFrame } from "./vehicle/mirrors";
import { audio } from "./audio/audio";

// ---- renderer ----
const canvas = document.getElementById("game-canvas") as HTMLCanvasElement;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace; // sRGB output (GAME_SPEC §7)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
camera.position.set(5.4, 2.2, 5.8);

const showroom = new Showroom();
showroom.init(renderer);

const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = 0.06;
controls.target.set(0, 0.75, 0);
controls.minDistance = 3.2;
controls.maxDistance = 14;
controls.maxPolarAngle = Math.PI * 0.52;

const input = new Input();

// PC / Mobile switch (menu): Mobile shows the touch controls while driving
const touch = new TouchControls(
  document.getElementById("app")!,
  (d) => {
    document.querySelectorAll<HTMLElement>("#device-switch button").forEach((b) => b.classList.toggle("on", b.dataset.dev === d));
  },
  (steer, throttle, brake) => input.setTouchAxes(steer, throttle, brake),
);
document.querySelectorAll<HTMLElement>("#device-switch button").forEach((b) => {
  b.addEventListener("click", () => touch.set(b.dataset.dev === "mobile" ? "mobile" : "pc"));
});

// ---- DOM refs ----
const $ = (id: string) => document.getElementById(id)!;
const appEl = $("app");
const el = {
  name: $("car-name"),
  engine: $("car-engine"),
  power: $("car-power"),
  torque: $("car-torque"),
  mass: $("car-mass"),
  gearbox: $("car-gearbox"),
  tyres: $("car-tyres"),
  dots: $("car-dots"),
  driverName: $("driver-name"),
  mapName: $("map-name"),
  chaseName: $("chase-name"),
  chaseMode: $("chase-mode"),
  soundName: $("sound-name"),
  loading: $("loading"),
};

// ---- state ----
const DRIVER_STORAGE_KEY = "ddr.driver";
let cars: CarsFile | null = null;
let index = 0;
let selectSeq = 0;
let startingDrive = false;
let driverManager: DriverManager | null = null;
let driverChoices: string[] = ["none"];
let driverIndex = 0;
let driverSeq = 0;
const driverRigs = new Map<string, DriverRig>();
let activeDriverRig: DriverRig | null = null;
let hud: Hud | null = null;
const MAP_STORAGE_KEY = "ddr.map";
let maps: MapDef[] = [{ id: "testpad", name: "Test pad", kind: "testpad" }];
let mapIndex = 0;
/** One physics world + scene per map, built the first time it is driven. */
const worlds = new Map<string, { physics: RAPIER.World; world: DriveWorld }>();
let pad: DriveWorld | null = null;
let minimap: Minimap | null = null;
const minimapImages = new Map<string, MinimapImage | null>();
let drive: Drive | null = null;
/** Police chase: 0 = off, 1..3 = easy / medium / hard. Races run on maps that have a race loop. */
const CHASE_MAPS = new Set(["bucharest", "nyc_i95"]);
const DEFAULT_CHASE_MAP = "bucharest";
const CHASE_STORAGE_KEY = "ddr.chase";
let chaseLevel = 0;
let race: RaceSession | null = null;
/** Open world: AI traffic on maps with road data. */
let traffic: TrafficSession | null = null;

function chaseDifficulty(): Difficulty | null {
  return chaseLevel > 0 ? DIFFICULTIES[chaseLevel - 1] : null;
}

function updateChaseLabel(): void {
  const d = chaseDifficulty();
  el.chaseName.textContent = d ? `Chase · ${d[0].toUpperCase() + d.slice(1)}` : "Open world";
  if (!d) {
    el.chaseMode.textContent = currentMap().radar ? "Drive anywhere · AI traffic" : "Drive anywhere";
    return;
  }
  const cop = cars?.cars[index]?.id === POLICE_CAR;
  el.chaseMode.textContent = cop
    ? `Police pursuit · you + ${{ easy: 5, medium: 3, hard: 1 }[d]} police vs ${RACERS} racers`
    : `Street race · ${RACERS} racers · ${{ easy: 2, medium: 4, hard: 8 }[d]} police`;
}

function updateSoundLabel(): void {
  const label = audio.muted ? "Off" : `${Math.round(audio.volume * 100)}%`;
  el.soundName.textContent = label;
  const t = document.getElementById("sound-toggle");
  if (t) {
    t.textContent = `♪ ${label}`;
    t.classList.toggle("off", audio.muted);
  }
}

function changeVolume(d: number): void {
  audio.setVolume(audio.volume + d);
  updateSoundLabel();
  audio.ui("move");
}

function toggleMute(): void {
  audio.toggleMute();
  updateSoundLabel();
  if (!audio.muted) audio.ui("select");
}

function selectChase(level: number): void {
  if (drive || startingDrive) return;
  chaseLevel = ((level % 4) + 4) % 4;
  audio.ui("move");
  try {
    localStorage.setItem(CHASE_STORAGE_KEY, String(chaseLevel));
  } catch {
    // ignore storage errors in restricted contexts
  }
  // races run on maps with a race loop
  if (chaseLevel > 0 && !CHASE_MAPS.has(currentMap().id)) {
    const mi = maps.findIndex((m) => m.id === DEFAULT_CHASE_MAP);
    if (mi >= 0) selectMap(mi);
  }
  updateChaseLabel();
}

function fmt(n: number, digits = 0): string {
  return n.toFixed(digits);
}

function specPanel(c: CarDef): void {
  el.name.textContent = c.name;
  el.engine.textContent = c.engine;
  el.power.textContent = `${c.power_kw} kW (${fmt(c.power_kw * 1.341)} hp) @ ${c.power_rpm}`;
  el.torque.textContent = `${c.torque_nm} N·m @ ${c.torque_rpm}`;
  el.mass.textContent = `${c.mass_kg} kg`;
  el.gearbox.textContent = `5-speed, ${c.drive}, final ${fmt(c.final_drive, 2)}`;
  el.tyres.textContent = c.tyres;
  el.dots.replaceChildren(
    ...(cars?.cars.map((car, i) => {
      const d = document.createElement("div");
      d.className = `dot${i === index ? " active" : ""}`;
      d.title = car.name;
      return d;
    }) ?? []),
  );
}

function currentDriverId(): string {
  return driverChoices[driverIndex] ?? "none";
}

function updateDriverLabel(): void {
  const id = currentDriverId();
  if (id === "none" || !driverManager) {
    el.driverName.textContent = "None";
    return;
  }
  el.driverName.textContent = driverManager.getDriverDef(id)?.name ?? id;
}

async function syncMountedDriver(): Promise<void> {
  updateDriverLabel();
  if (!cars) return;
  const seq = ++driverSeq;
  const id = currentDriverId();
  const carDef = cars.cars[index];
  const car = showroom.getCached(carDef.id);

  if (!driverManager || id === "none" || !car) {
    if (activeDriverRig) {
      activeDriverRig.unmount();
      activeDriverRig = null;
    }
    drive?.setDriver(null);
    return;
  }

  let rig = driverRigs.get(id);
  if (!rig) {
    try {
      rig = await driverManager.createRig(id);
    } catch (err) {
      console.warn(`[driver] failed to load "${id}":`, err);
      return;
    }
    if (!driverRigs.has(id)) {
      driverRigs.set(id, rig);
    } else {
      rig.dispose();
      rig = driverRigs.get(id)!;
    }
  }

  if (seq !== driverSeq) return;
  const latestDef = cars.cars[index];
  const latestCar = showroom.getCached(latestDef.id);
  if (!latestCar) return;

  if (activeDriverRig && activeDriverRig !== rig) {
    activeDriverRig.unmount();
  }
  activeDriverRig = rig;
  const interior = driverManager.getInteriorTargets(latestDef.id, latestDef);
  rig.setCockpitMode(drive ? drive.currentCameraMode === "cockpit" : false);
  rig.mount(latestCar.root, latestDef, interior);
  rig.update(0, {
    seatForward: tuning.num("seat.forward", 0),
    seatHeight: tuning.num("seat.height", 0),
    handGripAngleDeg: tuning.num("driver.handGripAngle", 90),
  });
  drive?.setDriver(rig);
}

function currentMap(): MapDef {
  return maps[mapIndex] ?? maps[0];
}

function updateMapLabel(): void {
  const m = currentMap();
  el.mapName.textContent = m.name;
  el.mapName.title = m.place ?? m.name;
}

function selectMap(i: number): void {
  if (drive || startingDrive || maps.length === 0) return;
  mapIndex = ((i % maps.length) + maps.length) % maps.length;
  audio.ui("move");
  // another map: no race loop there, chase off
  if (chaseLevel > 0 && !CHASE_MAPS.has(currentMap().id)) {
    chaseLevel = 0;
    updateChaseLabel();
  }
  try {
    localStorage.setItem(MAP_STORAGE_KEY, currentMap().id);
  } catch {
    // ignore storage errors in restricted contexts
  }
  updateMapLabel();
  updateChaseLabel();
}

/** Build (once) and return the physics world and scene of a map. */
async function worldFor(def: MapDef): Promise<DriveWorld> {
  const cached = worlds.get(def.id);
  if (cached) return cached.world;
  await RAPIER.init();
  const physics = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  physics.timestep = 1 / 240;
  const env = showroom.envTexture;
  if (!env) throw new Error("showroom HDRI not loaded");
  let w: DriveWorld;
  if (def.kind === "testpad") {
    w = new Testpad(RAPIER, physics, env);
  } else {
    w = await CityMap.load(RAPIER, physics, env, def, Math.min(4, renderer.capabilities.getMaxAnisotropy()), (f) => {
      el.loading.textContent = `Loading ${def.name}… ${Math.round(f * 100)}%`;
    });
  }
  worlds.set(def.id, { physics, world: w });
  return w;
}

async function selectDriver(i: number): Promise<void> {
  if (driverChoices.length === 0) return;
  driverIndex = ((i % driverChoices.length) + driverChoices.length) % driverChoices.length;
  audio.ui("move");
  try {
    localStorage.setItem(DRIVER_STORAGE_KEY, currentDriverId());
  } catch {
    // ignore storage errors in restricted contexts
  }
  await syncMountedDriver();
}

async function select(i: number): Promise<void> {
  if (!cars) return;
  const seq = ++selectSeq;
  if (i !== index) audio.ui("move");
  index = ((i % cars.cars.length) + cars.cars.length) % cars.cars.length;
  const def = cars.cars[index];
  let car = showroom.getCached(def.id);
  if (!car) {
    el.loading.textContent = `Loading ${def.name}…`;
    el.loading.classList.remove("done");
    car = await showroom.loadCar(def);
  }
  if (seq !== selectSeq) return;
  showroom.select(def.id);
  specPanel(car.def);
  updateChaseLabel();
  await syncMountedDriver();
  if (seq === selectSeq && !startingDrive) el.loading.classList.add("done");
}

// ---- show / drive mode switching ----
async function startDrive(): Promise<void> {
  if (drive || startingDrive || !cars) return;
  const def = cars.cars[index];
  const car = showroom.getCached(def.id);
  if (!car) return;
  startingDrive = true;
  audio.ui("select");
  try {
    el.loading.textContent = "Starting engine…";
    el.loading.classList.remove("done");
    await syncMountedDriver();
    const mapDef = currentMap();
    el.loading.textContent = mapDef.kind === "testpad" ? "Starting engine…" : `Loading ${mapDef.name}…`;
    pad = await worldFor(mapDef);
    el.loading.textContent = "Starting engine…";
    if (!hud) hud = new Hud(appEl);
    hud.set(true);

    if (!minimap) minimap = new Minimap(appEl);
    if (pad.radar) {
      minimap.setRadar(pad.radar);
    } else {
      if (!minimapImages.has(mapDef.id)) {
        const src = pad.minimapSource;
        minimapImages.set(mapDef.id, src ? captureTopDown(renderer, pad.scene, src.bounds, src.hide) : null);
      }
      minimap.setImage(minimapImages.get(mapDef.id) ?? null);
    }
    minimap.show(true);
    renderer.toneMappingExposure = pad.exposure;
    const difficulty = chaseDifficulty();
    const aiDrivers = currentDriverId() !== "none" ? driverManager : null;
    if (difficulty && CHASE_MAPS.has(mapDef.id)) {
      el.loading.textContent = "Lining up the racers…";
      race = await RaceSession.create(
        RAPIER,
        pad,
        import.meta.env.BASE_URL,
        mapDef.id,
        { playerCar: def, playerLoaded: car, cars: cars.cars, difficulty, driverManager: aiDrivers },
        minimap,
        appEl,
      );
      hud.showHint(
        `W/↑ gas · S/↓ brake, hold to reverse · A D steer · Space handbrake · N map · C camera · mouse / Q E X look · ${def.id === POLICE_CAR ? "V siren · " : ""}B sound · Esc car select`,
      );
    } else {
      if (pad.radar) {
        el.loading.textContent = "Filling the streets…";
        traffic = await TrafficSession.create(RAPIER, pad, cars.cars, minimap, aiDrivers);
      }
      hud.showHint(
        `W/↑ gas · S/↓ brake, hold to reverse · A D steer · Space handbrake · T next start · N map · C camera · mouse / Q E X look (stopped: drag to look around) · ${def.id === POLICE_CAR ? "V siren · " : ""}B sound · Esc car select`,
      );
    }
    drive = new Drive(RAPIER, pad, def, car, input, hud, exitDrive, activeDriverRig, race ?? traffic);
    race?.attach(drive);
    traffic?.attach(drive);
    audio.startDrive(def.id);
    resize();
    appEl.classList.add("drive");
    controls.enabled = false;
    el.loading.classList.add("done");
  } catch (err) {
    console.error(err);
    el.loading.textContent = `Could not start: ${String(err)}`;
    throw err;
  } finally {
    startingDrive = false;
  }
}

function exitDrive(): void {
  if (!drive) return;
  const def = drive.def;
  touch.releaseAll();
  audio.stopDrive();
  audio.ui("back");
  race?.dispose();
  race = null;
  traffic?.dispose();
  traffic = null;
  drive.detachVisuals();
  drive = null;
  showroom.dockCar(def);
  hud?.set(false);
  minimap?.show(false);
  renderer.toneMappingExposure = 1.05;
  appEl.classList.remove("drive");
  controls.enabled = true;
}

// ---- input: keyboard + touch buttons ----
function onKey(ev: KeyboardEvent): void {
  if (ev.repeat) return;
  if (ev.code === "KeyB") toggleMute();
  if (drive && ev.code === "KeyV" && drive.def.id === POLICE_CAR) audio.toggleSiren();
  if (drive && ev.code === "KeyN") minimap?.toggle();
  if (drive) return; // driving keys are read from Input each frame
  switch (ev.code) {
    case "ArrowLeft":
    case "KeyA":
      void select(index - 1);
      break;
    case "ArrowRight":
    case "KeyD":
      void select(index + 1);
      break;
    case "ArrowUp":
      void selectDriver(driverIndex - 1);
      break;
    case "ArrowDown":
      void selectDriver(driverIndex + 1);
      break;
    case "KeyM":
      selectMap(mapIndex + (ev.shiftKey ? -1 : 1));
      break;
    case "KeyG":
      selectChase(chaseLevel + (ev.shiftKey ? -1 : 1));
      break;
    case "Enter":
    case "Space":
      ev.preventDefault();
      void startDrive();
      break;
  }
}
window.addEventListener("keydown", onKey);
$("nav-prev").addEventListener("click", () => void select(index - 1));
$("nav-next").addEventListener("click", () => void select(index + 1));
$("driver-prev").addEventListener("click", () => void selectDriver(driverIndex - 1));
$("driver-next").addEventListener("click", () => void selectDriver(driverIndex + 1));
$("drive-btn").addEventListener("click", () => void startDrive());
$("map-prev").addEventListener("click", () => selectMap(mapIndex - 1));
$("map-next").addEventListener("click", () => selectMap(mapIndex + 1));
$("chase-prev").addEventListener("click", () => selectChase(chaseLevel - 1));
$("chase-next").addEventListener("click", () => selectChase(chaseLevel + 1));
$("sound-prev").addEventListener("click", () => changeVolume(-0.1));
$("sound-next").addEventListener("click", () => changeVolume(0.1));
$("sound-name").addEventListener("click", () => toggleMute());
$("sound-toggle").addEventListener("click", () => toggleMute());
updateSoundLabel();

// ---- resize ----
function resize(): void {
  const w = renderer.domElement.clientWidth || window.innerWidth;
  const h = renderer.domElement.clientHeight || window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  if (drive) {
    drive.camera.aspect = w / h;
    drive.camera.updateProjectionMatrix();
  }
}
new ResizeObserver(resize).observe(renderer.domElement.parentElement ?? renderer.domElement);
resize();

// ---- WebGL context loss: keep the page alive, say so ----
renderer.domElement.addEventListener("webglcontextlost", (ev) => {
  ev.preventDefault();
  el.loading.textContent = "WebGL context lost — reload the page";
  el.loading.classList.remove("done");
});

// Dev-only handle for profiling maps (draw calls, triangles, scene graph).
if (import.meta.env.DEV) {
  (window as unknown as { __DDR_DEBUG__: unknown }).__DDR_DEBUG__ = {
    renderer,
    scene: () => pad?.scene ?? null,
    teleport: (x: number, y: number, z: number, yawDeg: number) => drive?.teleport({ x, y, z, yawDeg }),
    spectate: (i: number) => {
      if (race) race.spectate = i;
    },
  };
}

// ---- playtest bridge (AGENTS.md rule 4) ----
declare global {
  interface Window {
    __OHMYGAME_PLAYTEST__?: {
      snapshot(): Record<string, unknown>;
      start(carId?: string, mapId?: string, chase?: Difficulty | "off"): Promise<void>;
      maps(): string[];
      setCamera(mode: CameraMode): void;
      setDriver(id: string): Promise<void>;
    };
  }
}
window.__OHMYGAME_PLAYTEST__ = {
  snapshot() {
    if (drive) {
      const s = drive.snapshot();
      s.map = currentMap().id;
      if (race) s.race = race.snapshot();
      if (traffic) s.traffic = traffic.snapshot();
      s.audio = audio.snapshot();
      if (loopError) s.loopError = loopError;
      return s;
    }
    const pos = new THREE.Vector3();
    camera.getWorldPosition(pos);
    return {
      mode: "showroom",
      car: showroom.current ?? "",
      driver: currentDriverId(),
      cameraMode: "showroom-orbit",
      speedKmh: 0,
      rpm: 0,
      gear: "N",
      shifting: false,
      lap: 0,
      lapTimeMs: 0,
      carPosition: [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)],
      audio: audio.snapshot(),
    };
  },
  /** Test-only: jump straight into drive mode with a given car (AGENTS.md rule 4). */
  maps() {
    return maps.map((m) => m.id);
  },
  async start(carId?: string, mapId?: string, chase?: Difficulty | "off") {
    if (!cars) return;
    if (chase) selectChase(chase === "off" ? 0 : DIFFICULTIES.indexOf(chase) + 1);
    if (mapId) {
      const mi = maps.findIndex((m) => m.id === mapId);
      if (mi >= 0) selectMap(mi);
    }
    const i = carId ? cars.cars.findIndex((c) => c.id === carId) : -1;
    await select(i >= 0 ? i : index);
    await startDrive();
  },
  setCamera(mode: CameraMode) {
    if (!drive) return;
    if ((CAMERA_MODES as readonly string[]).includes(mode)) {
      drive.setCameraMode(mode);
    }
  },
  async setDriver(id: string) {
    const idx = driverChoices.indexOf(id);
    if (idx >= 0) {
      await selectDriver(idx);
    }
  },
};

tuning.onChange((id) => {
  if (!drive && activeDriverRig && (id === "seat.forward" || id === "seat.height" || id === "driver.handGripAngle")) {
    activeDriverRig.update(0, {
      seatForward: tuning.num("seat.forward", 0),
      seatHeight: tuning.num("seat.height", 0),
      handGripAngleDeg: tuning.num("driver.handGripAngle", 90),
    });
  }
});

// ---- boot: cars.json, drivers.json, first car + driver, preload, tuning ----
(async () => {
  try {
    const [carsData, driversData] = await Promise.all([
      loadCarsFile(),
      loadDriversFile().catch((e) => {
        console.warn("[drivers] not loaded:", e);
        return null;
      }),
    ]);
    cars = carsData;
    if (driversData && driversData.drivers.length > 0) {
      driverManager = new DriverManager(driversData);
      driverChoices = [...driversData.drivers.map((d) => d.id), "none"];
      let saved: string | null = null;
      try {
        saved = localStorage.getItem(DRIVER_STORAGE_KEY);
      } catch {
        saved = null;
      }
      const savedIdx = saved ? driverChoices.indexOf(saved) : -1;
      driverIndex = savedIdx >= 0 ? savedIdx : 0;
    } else {
      driverChoices = ["none"];
      driverIndex = 0;
    }
    updateDriverLabel();
    try {
      const mf = await loadMapsFile(import.meta.env.BASE_URL);
      if (mf.maps.length) maps = mf.maps;
    } catch (e) {
      console.warn("[maps] not loaded:", e);
    }
    let savedMap: string | null = null;
    try {
      savedMap = localStorage.getItem(MAP_STORAGE_KEY);
    } catch {
      savedMap = null;
    }
    mapIndex = Math.max(0, savedMap ? maps.findIndex((m) => m.id === savedMap) : 0);
    updateMapLabel();
    try {
      chaseLevel = Math.max(0, Math.min(3, Number(localStorage.getItem(CHASE_STORAGE_KEY)) || 0));
    } catch {
      chaseLevel = 0;
    }
    if (!CHASE_MAPS.has(currentMap().id)) chaseLevel = 0;
    updateChaseLabel();
    tuning.load().catch((e) => console.warn("[tuning] not loaded:", e));
    await select(0);
    el.loading.classList.add("done");
  } catch (err) {
    console.error(err);
    el.loading.textContent = `Failed to load: ${String(err)}`;
  }
})();

// ---- loop ----
let lastFrame = performance.now();
let loopError: string | null = null;
renderer.setAnimationLoop(() => {
  // Own frame timer: a shared THREE.Clock also feeds the editor's render loop,
  // and two consumers of getDelta() leave the game with dt = 0.
  const now = performance.now();
  // 1 s clamp: the headless capture window can throttle rAF to ~1 fps; the
  // drive loop catches up with sub-steps, so the sim keeps real time.
  const dt = Math.min((now - lastFrame) / 1000, 1.0);
  lastFrame = now;
  try {
    if (drive) {
      drive.update(dt);
    }
    if (drive && race) race.spectateCam(drive.camera);
    if (race?.wantsRestart) {
      exitDrive();
      void startDrive();
    }
    if (drive && minimap) {
      const p = drive.pose();
      minimap.update(p.x, p.z, p.yaw, p.speedKmh, dt);
    }
    if (drive) {
      beginMirrorFrame();
      renderer.render(pad!.scene, drive.camera);
    } else {
      showroom.update(dt);
      controls.update();
      renderer.render(showroom.scene, camera);
    }
  } catch (e) {
    loopError = `${(e as Error).message} @ ${((e as Error).stack ?? "").split("\n")[1]?.trim()}`;
    console.error(e);
  }
  input.endFrame();
});
