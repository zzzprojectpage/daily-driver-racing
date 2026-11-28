# AGENTS.md — Daily Driver Racing

Rules for any coding agent working in this folder (OhMyGame's agent, OpenCode, or another one).
Read this file and `docs/GAME_SPEC.md` before you change anything.

## What we are building

An original, realistic driving game for the browser: four real 2000s cars, one circuit, time trial,
chase view and a full cockpit view. The handling and camera should feel like a modern simulation-style
racing game on a console. The name, menus, HUD, music and tracks are our own. Do not copy names, logos,
menus, sounds or track layouts from any commercial game.

## Stack (do not change without asking)

- TypeScript + Vite + Three.js (plain Three.js, no React).
- Rapier (`@dimforge/rapier3d-compat`) only for collisions and ray casts. The car's tyre, suspension and
  drivetrain model is our own code in `src/vehicle/` (see `docs/GAME_SPEC.md`).
- HUD and menus in DOM/CSS, not in WebGL.
- `npm run dev` starts the preview, `npm run build` must pass with no TypeScript errors.

## Assets you must use

- Cars: `assets/cars/cars.json` lists the four cars. Each GLB is already at real-world scale in metres,
  +Y up, the car faces -Z, +X is the car's right side, the origin is on the ground midway between the axles.
- Every car GLB has these nodes: `car_root`, `body`, `wheel_FL`, `wheel_FR`, `wheel_RL`, `wheel_RR`, and
  `steering_wheel` (Focus: not separate, see cars.json). The Mazda also has `caliper_FL/FR/RL/RR`
  (brake calipers: they steer with the wheel but never spin).
- Each wheel node's origin is the wheel centre. Spin a wheel about its local X axis. Steer the front
  wheels about Y. Use a parent "steer" object and a child "spin" object so the two rotations never mix.
- `steering_wheel`: its origin is the hub. Rotate it with
  `quaternion.setFromAxisAngle(axis, angle)` composed onto its rest quaternion, where `axis` is
  `steering_wheel.axis_gltf` from cars.json.
- `mirrors` in cars.json is the mirror glass of each car (made by tools/bl_mirrors.py); src/vehicle/mirrors.ts
  renders them live. Rerun the tool after changing a car GLB.
- `driver_eye_gltf` in cars.json is the cockpit camera position in car space. It is an estimate: expose
  it in the Tune panel.
- Copy the GLBs into `public/assets/cars/` (or serve `assets/` as Vite's public dir). Do not edit the GLB
  files; change looks in code (materials) instead.
- Textures, HDRIs and sounds: only CC0 or CC-BY files from the sites in `docs/RESOURCES.md`. Put each in
  `public/assets/...` and add a line to `CREDITS.md` (name, author, licence, URL).

## Target hardware

The game runs on a PC whose display card is a GeForce GTX 750 Ti (2 GB VRAM). Keep a "Low / Medium /
High" quality setting. Medium must hold 60 fps at 1920×1080 in the cockpit view on that card:
pixel ratio 1, textures at most 2048 px, one shadow-casting light, no screen-space reflections.

## How to work

1. Build the milestones in `docs/PROMPTS.md` in order (1, 2, 3, 3b, 4, 5, 6). Finish, build and
   playtest one before you start the next, and record it in `docs/PROGRESS.md`.
2. Small steps: change, run `npm run build`, fix errors, then check in the game.
3. A build that passes is not a playtest. When OhMyGame's `game_use` tool is available, open the game,
   drive (hold W/↑ for 4 s, steer with A/D), capture screenshots in each camera, and look at them.
4. Expose `window.__OHMYGAME_PLAYTEST__ = { snapshot() }` returning speed (km/h), rpm, gear, car id,
   camera mode, lap, lap time and car position, so playtests can read the game state.
5. Put the 5–10 handling values that matter most in `public/tuning.json` (OhMyGame Tune panel format,
   see `docs/GAME_SPEC.md`), read them with `fetch`, and apply changes live.
6. Never claim you tested something you did not run. At the end of each milestone, list what works,
   what does not, and what you did not test.
7. Do not delete `assets/`, `docs/`, `AGENTS.md` or `CREDITS.md`. Do not leave a dev server running.
