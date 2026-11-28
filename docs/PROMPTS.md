# Prompts for the local model

Paste the **Start prompt** into OhMyGame's chat. It builds the whole game, milestone by milestone,
following the milestone blocks further down (you only paste those yourself to redo one). If the agent
stops or the chat gets too long, open a new chat and paste the Start prompt again: it reads
docs/PROGRESS.md and carries on. If something breaks, use the Fix prompt at the end.

## Start prompt (paste this one)

```
You are building "Daily Driver Racing" in this folder: an original, realistic browser driving game
(Three.js + TypeScript + Vite + Rapier) with four real 2000s cars, a cockpit view with a turning
steering wheel and the person's own drivers, one circuit and time trial.

Before you write code, read these files completely:
- AGENTS.md (rules: stack, assets, GTX 750 Ti limits, testing)
- docs/GAME_SPEC.md (the design: steering, physics, cameras, drivers, track, graphics)
- docs/PROMPTS.md (the build plan: milestones 1, 2, 3, 3b, 4, 5, 6)
- docs/PROGRESS.md (what is already done)
- assets/cars/cars.json (the four cars: files, node names, sizes, engines)

Then build the game milestone by milestone, starting with the first one that docs/PROGRESS.md does
not mark as done. For each milestone:
1. Follow its block in docs/PROMPTS.md exactly. "Milestone N only" means: finish N before you start
   N+1.
2. Work in small steps. After each step run npm run build and fix every error.
3. Playtest with game_use: open the game, drive, capture screenshots and read
   window.__OHMYGAME_PLAYTEST__.snapshot(). Look at the screenshots and fix what is wrong.
4. Update docs/PROGRESS.md: status, what works, what does not, what you did not test, and the
   numbers you measured.
5. Write me a 3-5 line report, then go straight on to the next milestone.

The design is decided: do not redo it, do not ask me to approve mockups, and do not generate images,
3D models, video or audio with OhMyGame's media tools (no provider is set up). Use the cars in
assets/cars, the drivers in assets/drivers, and CC0/CC-BY files from the sites in
docs/RESOURCES.md (credit them in CREDITS.md). If OhMyGame wants a design document on the canvas,
put a short summary of docs/GAME_SPEC.md there.

Stop and ask me only if you are truly blocked (something is missing that you cannot make or
download). Never claim a test you did not run. Do not rewrite systems that already work.
Start now with the first unfinished milestone.
```

---

## Prompt 1 — project, car showroom

```
Read AGENTS.md and docs/GAME_SPEC.md first. Follow them exactly.

Milestone 1 only:
1. Set up the project in this folder: Vite + TypeScript + Three.js + @dimforge/rapier3d-compat.
   Keep assets/, docs/, AGENTS.md and CREDITS.md. Serve assets/ so that assets/cars/cars.json and the
   GLBs load at /assets/... (Vite publicDir or a copy into public/assets).
2. Load assets/cars/cars.json. Build a car-select screen: the selected car stands on a turntable in a
   showroom lit by an HDRI (download one CC0 outdoor HDRI from Poly Haven, 2K .hdr, see
   docs/RESOURCES.md, credit it in CREDITS.md). Arrow keys / gamepad switch between the four cars, and
   a DOM panel shows name, engine, power, mass and gearbox from cars.json.
3. Renderer: ACES filmic tone mapping, sRGB output, soft shadow under the car, orbit camera.
4. Find the wheel_FL/FR/RL/RR and steering_wheel nodes by name and log their positions once, to prove
   they load.
5. npm run build must pass. Then playtest with game_use: open, capture the car-select screen for each of
   the four cars, look at the screenshots and fix anything wrong (black car, wrong scale, car upside
   down, missing textures).
Report what works, what does not, and what you did not test.
```

## Prompt 2 — driving physics on a test pad

```
Read AGENTS.md and docs/GAME_SPEC.md sections 2, 3 and 10. Milestone 2 only:
1. A flat 400 m test pad with a PBR asphalt texture (CC0 from Poly Haven or ambientCG, 2K, credited)
   and some cones.
2. The vehicle model in src/vehicle/ exactly as in GAME_SPEC section 3: Rapier rigid body, 4 ray-cast
   suspensions, simplified Pacejka tyres with friction ellipse, torque curve and gears from cars.json,
   automatic gearbox, ABS, fixed 1/240 s step with interpolation.
3. The steering pipeline from section 2 (input, assist, Ackermann, return to centre) for keyboard and
   gamepad. Front wheels steer, all wheels spin at the right speed.
4. Chase camera. HUD: speed km/h, gear, rpm bar.
5. public/tuning.json with the values in section 10, applied live through window.__OHMYGAME_TUNING__.
6. window.__OHMYGAME_PLAYTEST__.snapshot() as described in AGENTS.md.
7. Check: 0–100 km/h for the Logan should take about 11–13 s; a full-lock turn at 20 km/h should not
   spin the car; at 120 km/h full steering input must not spin the car either.
   Measure these with game_use and snapshot(), and report the numbers.
```

## Prompt 3 — cockpit view and steering wheel

```
Read AGENTS.md and docs/GAME_SPEC.md sections 2, 4 and 5. Milestone 3 only:
1. Camera modes: cockpit, chase near, chase far, bumper. C cycles them; Q/E/X look left/right/back.
2. Cockpit camera at driver_eye from cars.json, FOV from tuning, head motion from lateral and
   longitudinal G and yaw rate as in section 4. Light the interior so the dashboard is readable.
3. Rotate the steering_wheel node about its axis: steeringWheelAngle = roadWheelAngle × steering_ratio.
   The Focus has no separate steering wheel: skip it for that car.
4. The Mazda's caliper nodes steer with the front wheels but do not spin.
5. Playtest with game_use: drive a slow left and right circle in the cockpit view for each car and
   capture screenshots with the wheel turned. Check the steering wheel turns the same way as the
   front wheels and the view is from the driver's seat (left-hand drive).
```

## Prompt 3b — drivers (after Prompt 3)

```
Read AGENTS.md and docs/GAME_SPEC.md section 5. Drivers milestone only.
The person put their own driver models in assets/drivers/. Use them as provided; do not download
other drivers and never edit or delete the original files.
1. List assets/drivers/ and identify each driver (one file or one folder per driver): format,
   textures, skeleton and bone names, units.
2. Convert anything that is not .glb to .glb with Blender in the background
   (blender -b --factory-startup -P <your script> -- <input> <output>), keeping skeleton and
   textures. Save as assets/drivers/<id>/<id>.glb next to the originals.
3. Write assets/drivers/drivers.json: id, display name (from the folder or file name), glb path,
   height in metres, and a bone map: hips, spine, neck, head, upper arm / forearm / hand (left and
   right), thigh / calf / foot (left and right).
4. Scale each driver to a standing height of 1.75–1.85 m. Seat them in the driver's seat of every car:
   hips on the seat, knees bent, feet at the pedals, eyes within 3 cm of driver_eye from cars.json.
   The cockpit camera stays at driver_eye; hide the driver's head and hair meshes in the cockpit view
   only, so nothing blocks the camera. Show the whole driver in the chase views.
5. Hands: your own analytic two-bone IK per arm in src/drivers/ik.ts. Both hands hold the
   steering_wheel rim at 9 and 3 o'clock and follow its rotation; past ±120° one hand lets go and
   re-grips (hand-over-hand). The Focus has no separate steering wheel: keep its hands at 9 and 3.
   If a model has no skeleton, seat it in a fixed pose and say so in the report.
6. Driver select on the car-select screen: left/right picks the car, up/down picks the driver; save
   the choice in localStorage. The chosen driver sits in the chosen car.
7. Add to public/tuning.json: seat forward/back, seat height, hand grip angle.
8. npm run build must pass. Playtest with game_use: for each driver capture the cockpit view with the
   wheel at 0°, 90° left and 90° right, plus one chase-view picture. Look at them and fix arms through
   the body, floating hands, or a head in the camera.
Report what works, what does not, and what you did not test.
```

## Prompt 4 — the circuit and lap timing

```
Read AGENTS.md and docs/GAME_SPEC.md section 6. Milestone 4 only:
1. Build an original ~3.5 km circuit in src/track/ from a closed Catmull-Rom spline with elevation
   changes: 12 m asphalt road with edge lines, red/white kerbs at apexes, grass and gravel run-off,
   barriers with Rapier colliders, instanced trees, start/finish gantry.
2. Use CC0 PBR textures (asphalt, grass, gravel, concrete) from docs/RESOURCES.md, 2K max, credited.
3. Lap timing with 3 sectors, best lap in localStorage, ghost of the best lap.
4. Track-select screen; reset-to-track key (R).
5. Playtest a full lap with game_use and report the lap time and frame rate.
```

## Prompt 5 — graphics polish and performance

```
Read AGENTS.md and docs/GAME_SPEC.md section 7. Milestone 5 only:
1. Sun shadows (cascaded or camera-fitted), HDRI sky, optional SMAA, bloom and ambient occlusion.
2. Brake lights and reverse lights, skid marks, light tyre smoke when sliding.
3. Quality presets Low / Medium / High and an FPS counter on F3. Medium must reach 60 fps at 1080p in
   the cockpit view on the GTX 750 Ti (2 GB). Measure the FPS in each preset and report it.
```

## Prompt 6 — sound, menus, drivers

```
Read AGENTS.md and docs/GAME_SPEC.md sections 5, 8 and 9. Milestone 6 only:
1. Engine sound from CC0/CC-BY loops cross-faded by rpm and throttle; tyre squeal; wind.
2. Full menus: title, car select, track select, pause, results, settings (controls, assists, graphics,
   audio). Our own visual design.
3. Drivers are already in (Prompt 3b): keep them working with the new menus and settings.
```

## Fix prompt (use any time)

```
Something is wrong: <describe what you see, or attach a screenshot>.
Read AGENTS.md. Find the cause first (read the code and the console errors, use game_use and
snapshot()), then make the smallest fix, run npm run build, and playtest again. Do not rewrite
working systems.
```
