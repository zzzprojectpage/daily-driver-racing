# Progress

The agent updates this file after each milestone. Status: todo / in progress / done.

| Milestone | Status | Works | Does not work / not tested | Measured |
|---|---|---|---|---|
| 1 Project + car showroom | done | Vite+TS+Three+Rapier scaffold; all 4 GLBs load; turntable + CC0 HDRI showroom; ACES + sRGB + soft shadows + orbit; ← →/A D and buttons switch cars; DOM spec panel from cars.json; snapshot bridge | Focus renders white (cars.json says grey — GLB not edited, may tint in code later); showroom lighting a bit dark; gamepad not tested (no pad on this PC) | wheel+steering nodes found, positions match cars.json (±0.003 m); `npm run build` clean; 4 screenshots + 1 mobile (420 px) screenshot checked |
| 2 Driving physics on a test pad | todo | | | |
| 3 Cockpit view + steering wheel | todo | | | |
| 3b Drivers | todo | | | |
| 4 Circuit + lap timing | todo | | | |
| 5 Graphics polish + performance | todo | | | |
| 6 Sound and menus | todo | | | |

## Notes

- 2026-11-27 M1: car GLBs are copied into `public/assets/cars/` by `scripts/copy-assets.mjs` (run it after adding a car). HDRI: Poly Haven kloofendal puresky 2K, credited.
- 2026-11-27 M1: Focus GLB is white, spec says grey; per AGENTS.md we do not edit GLBs — a code-side paint tint is possible later.
- 2026-11-27: fifth car `logan_police` (2nd-gen Logan, Romanian Police livery) added to cars.json and copy-assets.mjs; front `caliper_FL/FR` nodes like the Mazda. Show it in the car select.
- 2026-11-28: sixth car `logan_race` (1st-gen Logan race car, roll cage, wing) added to cars.json and copy-assets.mjs; front `caliper_FL/FR` nodes. Show it in the car select.
- 2026-11-28: blue `logan` GLB rebuilt (tools/bl_transplant_logan.py): race-car lights, brakes (new `caliper_FL/FR` nodes) and Dacia logos, police-car interior and steering wheel (new pivot/axis/driver_eye in cars.json), clear front glass (alpha blend). Recheck its cockpit view.

- 2026-11-28: live rear-view mirrors on all six cars (src/vehicle/mirrors.ts, hooked in showroom.ts loadCar). cars.json `mirrors` holds each glass (L, R, C: centre, normal, outline), measured by tools/bl_mirrors.py. Each mirror renders the scene from the reflected eye through an off-axis frustum, only while it is on screen; the reflecting plane is pre-adjusted for driver_eye. Tune ids (optional): `mirrors.on`, `mirrors.res` (scale, default 1 = 320 px side / 512 px interior), `mirrors.maxDist`, `mirrors.sideYawDeg`. The cockpit camera's default pitch keeps the interior mirror just out of view. The Megane's rear glass is opaque in its model, so its interior mirror shows a black window.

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
