# Progress

The agent updates this file after each milestone. Status: todo / in progress / done.

| Milestone | Status | Works | Does not work / not tested | Measured |
|---|---|---|---|---|
| 1 Project + car showroom | done | Vite+TS+Three+Rapier scaffold; all 4 GLBs load; turntable + CC0 HDRI showroom; ACES + sRGB + soft shadows + orbit; ← →/A D and buttons switch cars; DOM spec panel from cars.json; snapshot bridge | Focus renders white (cars.json says grey — GLB not edited, may tint in code later); showroom lighting a bit dark; gamepad not tested (no pad on this PC) | wheel+steering nodes found, positions match cars.json (±0.003 m); `npm run build` clean; 4 screenshots + 1 mobile (420 px) screenshot checked |
| 2 Driving physics | done | Own 4-wheel model per GAME_SPEC (suspension, tyre relaxation, driveline, 5-speed auto with torque-converter one-way clutch, ABS/TC/ESC, brake bias, handbrake); arcade reverse (hold S at stop); stability fixes in (implicit tyre-force feedback, chassis-dragged tyre slip: straight launch, no low-speed yaw ring); crash rules with falling trees/poles, dents, airbags (crash.ts) | High-speed kerb/airborne behaviour not driven by a human; headless harness abandoned (verified in the real game in the browser instead) | In-browser playtests 2026-11-28: launch, steering, coast-down, T-bone contacts; physics 2-4 ms/frame with 15 cars in chase (headless Chromium, GTX 750 Ti) |
| 3 Cockpit + chase cameras | done | 4 cameras (cockpit / chase-near / chase-far / bumper), steering wheel turned on its glTF axis, driver eye + head motion (g-s, shift glance), mouse + touch-drag look (free 360° while stopped), live rear-view mirrors, 3D dashboard gauges (real needles extracted per car; Focus gets procedural dials — all 6 cars have live speedo + tacho) | Megane interior mirror shows black (opaque rear glass in model) | Screenshots checked in each camera (M1/M2 playtests) |
| 3b Drivers | done | Rig IK (two-bone, rest-pose agnostic): hands on wheel, head brace, pedals; seat + grip-angle tuning; cockpit close-ups; driver select in menu (↑ ↓ / buttons, saved); AI cars get random driver figures, updated when near | Driver models are the prepared GLB rigs only (no human customization) | bridge `snapshot().driverJoints`; seen in chase screenshots with AI drivers |
| 4 Laps / race | partial | Chase race = 3 laps of a fixed road loop on **both** city maps: route progress, lap + position HUD, finish times, standings (see chase notes below); open world free-roam on all maps; T jumps between map start points | Standalone time trial with per-lap splits and a ghost: not implemented | loops: Bucharest 7.2 km, NYC I-95 1.84 km; full 3-lap race never driven end-to-end by a human |
| 5 Graphics polish + performance | done | ACES + sRGB; shadow volume follows the car; cutout/decal/flat material rules per map; props (trees, lamps, signals, tram lines) that fall when hit; AI LOD models + merged plain materials; mobile/WebGL optimization pass (see notes) without lowering visual quality | "High" preset not measured at 1080p cockpit on the 750 Ti; NYC I-95 chase perf not measured (numbers below are the Bucharest chase) | Headless Chromium 1600x900 chase-far, 2026-11-28: open world 27-34 ms no traffic, 18-30 ms with traffic, chase 20-27 ms (all six modes) |
| 6 Sound and menus | done | Menus complete (car, driver, map, mode, PC/mobile, **Sound** volume row, all persisted). **Sound**: each car has its own engine sound cut from real recordings of that engine or its closest family (rpm-banked, pitch-flattened, seamless loops; on-throttle + overrun layers); dCi diesel knock + VGT turbo spool, Logan Cup overrun crackle, rev-limiter cut, cockpit muffle; tyre squeal, road/wind, real gearbox clunks, crashes + falling props, per-make starters; AI engines (nearest 4, positional), police sirens (nearest 2 chasing cops; V = own siren in the police Logan), countdown beeps + GO horn, win/lose, UI clicks; B mute everywhere, ♪ button on mobile | **Listening is by a human: the agent cannot hear.** Not checked by ear: each engine's character, cockpit balance, mix levels. Above each bank's top grain the sound is a pitched-up grain (diesel top 4200, Focus/Mazda/Mégane borrow K4M grains above their own recordings). Handbrake squeal not heard in a fast-running game (pane ran at <1 fps) | 2026-11-29: `node tools/audio/selftest.mjs` passes (every grain measured at its rpm, loop seams, licences, credits, 1.29 MB); in-browser bridge checks: sound rpm = physics rpm, on/off layers swap on lift-off, turbo spools 0→1 in ~1.5 s, countdown/GO/siren/mute events, 4 AI engines + 2 sirens in a Hard chase, tab hide suspends/resumes; audio CPU worst case 3.5 % of one core (offline render) |

## Notes

- 2026-11-27 M1: car GLBs are copied into `public/assets/cars/` by `scripts/copy-assets.mjs` (run it after adding a car). HDRI: Poly Haven kloofendal puresky 2K, credited.
- 2026-11-27 M1: Focus GLB is white, spec says grey; per AGENTS.md we do not edit GLBs — a code-side paint tint is possible later.
- 2026-11-27: fifth car `logan_police` (2nd-gen Logan, Romanian Police livery) added to cars.json and copy-assets.mjs; front `caliper_FL/FR` nodes like the Mazda. Show it in the car select.
- 2026-11-28: sixth car `logan_race` (1st-gen Logan race car, roll cage, wing) added to cars.json and copy-assets.mjs; front `caliper_FL/FR` nodes. Show it in the car select.
- 2026-11-28: blue `logan` GLB rebuilt (tools/bl_transplant_logan.py): race-car lights, brakes (new `caliper_FL/FR` nodes) and Dacia logos, police-car interior and steering wheel (new pivot/axis/driver_eye in cars.json), clear front glass (alpha blend). Recheck its cockpit view.
- 2026-11-28: live rear-view mirrors on all six cars (src/vehicle/mirrors.ts, hooked in showroom.ts loadCar). cars.json `mirrors` holds each glass (L, R, C: centre, normal, outline), measured by tools/bl_mirrors.py. Each mirror renders the scene from the reflected eye through an off-axis frustum, only while it is on screen; the reflecting plane is pre-adjusted for driver_eye. Tune ids (optional): `mirrors.on`, `mirrors.res` (scale, default 1 = 320 px side / 512 px interior), `mirrors.maxDist`, `mirrors.sideYawDeg`. The cockpit camera's default pitch keeps the interior mirror just out of view. The Megane's rear glass is opaque in its model, so its interior mirror shows a black window.
- 2026-11-28: 3D dashboard gauges (src/gauges.ts): the speedometer/tachometer needles inside each GLB are found at load (by material name + seeded geometry box, calibrated dial pivots in cars.json `gauges`) and rotated live; the Focus binnacle is blank in the model, so a procedural dual-dial cluster is built into it. No GLB files edited.

- 2026-11-28: **two modes** on the menu row *Mode* (G / Shift+G): **Open world** and **Chase · Easy/Medium/Hard**
  (chase switches the map to Bucharest; picking another map goes back to open world).
  - Open world (`src/race/traffic.ts`, `src/race/roadnet.ts`): drive anywhere; on maps with road data (Bucharest)
    14 AI traffic cars with random models, drivers (name, pace, 45-75 km/h) and random loops over the main roads,
    keeping right and passing slower cars. Cars spawn at random: far-behind cars leave and new ones appear 120-320 m
    away out of the camera's view; every 15-35 s one more is swapped. T, crashes and Enter work as before.
  - Chase (design: docs/superpowers/specs/2026-11-28-police-chase-design.md): 8 racing cars. Any car but the police
    Logan = you + 7 AI racers, 3 laps, police Easy 2 / Medium 4 / Hard 8, all out from the start (one behind the
    grid, the rest waiting at the roadside along the loop; they pull out and chase once a racer has passed). Police
    Logan = you hunt 8 AI racers, police in total Easy 6 / Medium 4 / Hard 2 (you included). Caught = under 8 km/h
    with a police car within 5.2 m for 2 s, or wrecked (AI: wall hit losing >= 40 km/h, anyone: car hit losing
    >= 55 km/h, you: the normal crash rules). Loop: 7.2 km around the outer boulevards,
    `assets/maps/bucharest/bucharest_race_route.json` from `tools/route/make_route.py` (control points in the file,
    overlay `tools/route/route_check.png`). The minimap stays on the right and draws the loop and the car blips.
  - AI cars use low-poly copies `assets/cars/<id>/<id>_lod.glb` (`blender -b -P tools/bl_lod.py -- <ids>`, ~31.6k
    tris, 512 px textures), merged into plain materials at load (the Megane's transmission glass alone made three.js
    draw the city twice). `Vehicle.step` is split into `applyStep` / `postStep` so all cars share one world step;
    car-to-car collisions (group 0x0008) only when AI cars are present.
  - Measured 2026-11-28, headless Chromium (ANGLE GL) on this PC's GTX 750 Ti, 1600x900, chase-far camera:
    open world without traffic 27-34 ms/frame; open world with traffic 18-30 ms; chase 20-27 ms (all six modes);
    physics 2-4 ms/frame. Not tested: a full 3-lap finish (~15 min), a human driving a whole race.
  - Bridge: `start(car, "bucharest", "easy"|"medium"|"hard"|"off")`, `snapshot().race` / `snapshot().traffic`;
    dev: `__DDR_DEBUG__.spectate(i)` follows an AI racer (i) or police car with the camera.

- 2026-11-28: **New York · I-95 map** (Washington Heights interchange, 99.Miles Sketchfab model, credited CC-free
  Standard + NoAI in CREDITS.md): built by `tools/maps/bl_build_i95.py` (scale 0.27, ground/wall collision GLB,
  textures capped 2K/1K), invisible drop-edge walls with visible concrete barriers
  (`tools/maps/edge_walls.py` → `i95_edges.json`), apartment facades cut from Wikimedia photos
  (`tools/maps/make_photo_facades.py`), 4 spawns, own fog/light/sun settings in maps.json.
- 2026-11-29: the I-95 map got `i95_radar.json` (vector radar data) and `nyc_i95_race_route.json`, a **1.84 km
  race loop** through the interchange and side streets (`tools/route/`). Chase mode now runs on **both** city maps:
  `main.ts` `CHASE_MAPS = {bucharest, nyc_i95}` (default stays Bucharest; picking I-95 keeps the chase if it was
  on). Open-world AI traffic works on I-95 too (road graph from the radar). Chase perf on I-95 not measured yet.
- 2026-11-28: minimap is a **vector radar** on maps with radar JSON (roads by class, buildings, water, parks;
  crisp at any zoom, 100 m cell index) and a rendered top-down picture on maps without (test pad). Chase draws
  the loop (orange, white start line) and blips: racers yellow, police flashing red/blue, caught grey with an X,
  traffic white; off-radar blips sit on the rim. North marker; zoom eases 0.7-1.6 px/m with speed; N toggles.
- 2026-11-28: **mobile controls** (src/touch.ts): analog joystick (gas/brake/steer), handbrake, camera and
  look-back buttons, top row (map, reverse, next start, restart, fullscreen, menu); menu row *PC / Mobile*
  (saved). Touch-drag looks around while driving; full free 360° look when stopped. Chase HUD, minimap and
  results box have compact mobile layouts.
- 2026-11-29: **performance pass, no visual quality loss** (commit "Optimize mobile/WebGL performance"):
  cockpit mirrors render one pass per frame staggered (`beginMirrorFrame`), mirrors fully off outside cockpit;
  minimap redraws throttled to 30 Hz; physics capped at 24 substeps/frame (no spiral-of-death after a hitch);
  map visuals get `matrixAutoUpdate = false`; AI cars culled at 350 m, shadows only within 45 m; traffic car
  count adapts to the road network size; props frustum-culled.
- 2026-11-29: full code inspection of all new systems (race, traffic, roadnet, route, minimap, touch, crash,
  gauges, i95 map) and `npm run build` verified clean. Not run in the browser this day — the perf numbers above
  are the 2026-11-28 headless runs (Bucharest chase). Next real playtest should cover: an I-95 chase
  (`start("logan", "nyc_i95", "hard")`) and I-95 open-world traffic.

## Audio (2026-11-29)

- Sources: 30 Freesound recordings (27 CC0, 3 CC BY), all in `CREDITS.md` (generated) and `public/assets/audio/manifest.json` (file-by-file map).
- Pipeline: `node tools/audio/fetch.mjs` (download + licence check into `assets/downloads/audio/`, gitignored), `node tools/audio/build.mjs` (engines + effects, ~1 min), `node tools/audio/selftest.mjs`.
- Engines (`tools/audio/engines.json`): Logan K7M 8V ← Renault 19 8V recordings (idle–5400 rpm, all own family); Mégane K4M ← Kangoo 1.6 16V + Duster 1.6 16V; Logan Cup ← Duster K4M exhaust + Renault 8V above 4200; Focus Zetec-SE ← Fiesta/Focus Sigma for idle–1700, K4M above; Mazda 3 MZR ← Mazda 6 MZR idle–4300 with K4M fill-ins; police Logan K9K dCi ← Qashqai + common-rail turbo-diesels (1.9 TDI/CDTi, 2.0 HDi) up to 4200.
- Runtime: `src/audio/` (audio.ts = buses, unlock, events, AI voices; engineVoice.ts = rpm-bank playback + modelled diesel/race/limiter layers). Keys: B mute, V siren (police Logan). Voice caps: 4 AI engines × 4 grains, 2 AI sirens.

## Still to do

1. Listen to every car and tune the mix by ear (Tune panel: `audio.engine.pitch`, `audio.cockpit.muffle`, `audio.siren.gain`); find higher-rpm recordings for the Focus Zetec-SE and Mazda MZR to replace the borrowed K4M grains.
2. Optional time-trial mode with per-lap splits on the loops (M4 leftover).
3. Playtest the I-95 chase end-to-end (perf + AI on a 1.84 km loop with elevation and tight ramps).
4. Quality setting Low/Medium/High is only implicit today (pixel ratio + culling); expose it per AGENTS.md.
