# Game spec — Daily Driver Racing

An original, simulation-style driving game in the browser. Four everyday European cars from the 2000s,
one fictional circuit, time trial, chase view and a detailed cockpit view. Everything below is our own
design; nothing is copied from a commercial game.

## 1. Cars

`assets/cars/cars.json` is the source of truth (paths, node names, measured wheelbase, track, wheel
radius, steering-wheel axis, driver eye point, engine and gearbox figures). The four cars:

| id | Car | Notes |
|---|---|---|
| `logan` | Dacia Logan, 1st generation (2004–2008), metallic blue | 1.6 8V, 5-speed, front-wheel drive |
| `megane` | Renault Mégane II sedan, phase 2 (2006), red | stand-in for the Mégane II CC (no free CC model exists) |
| `focus` | Ford Focus Mk1 sedan (1999), grey | stand-in for the Focus Mk1 estate; steering wheel is not a separate part |
| `mazda3` | Mazda 3 (BK) 5-door hatchback, purple | 2.0, 5-speed |

Engine, mass and gearbox numbers in cars.json are approximate public figures. Put them in the Tune
panel so they can be corrected while driving.

## 2. Steering pipeline (the part that must feel right)

Build it as separate, testable stages in `src/vehicle/steering.ts`:

1. **Input.** Keyboard (A/D or ←/→), gamepad left stick, or a steering wheel through the Gamepad API.
   Output: `steerInput` in [-1, 1]. Dead zone 0.05; for pads apply a curve `sign(x)·|x|^1.6`.
2. **Assist (keyboard and pad only; a real wheel bypasses this stage).**
   - Rate limit: the virtual wheel moves at most `steerSpeed` of full lock per second
     (3.0 at standstill, falling to 1.2 at 160 km/h). Returning to centre is 1.5× faster.
   - Speed-sensitive lock: maximum road-wheel angle falls from the car's full lock (≈36°) at 0 km/h to
     about 7° at 180 km/h, so a full stick input never spins the car at speed.
   - Counter-steer assist (0–1): when the rear slides (body slip angle > 4°), blend the target angle
     toward the direction of travel. 0 = off.
3. **Front wheels.** Road-wheel angle → left/right angles with Ackermann geometry from wheelbase and
   track (the inner wheel turns more).
4. **Steering wheel in the cockpit.** `steeringWheelAngle = roadWheelAngle × steeringRatio`
   (≈16:1, so full lock is about ±540–580°). Rotate the `steering_wheel` node about its axis from
   cars.json. The same angle drives the driver's hands (section 5).
5. **Self-aligning feel.** At speed the virtual wheel is pulled back toward centre by a term that grows
   with front lateral force and fades when the front tyres saturate (light steering = understeer).

## 3. Vehicle model (`src/vehicle/`)

Fixed time step 1/240 s (accumulator, max 8 sub-steps per frame); render with interpolation.

- **Body:** Rapier dynamic rigid body. Mass and yaw inertia from cars.json (inertia ≈ m·(wheelbase/2)²·0.9).
  Centre of gravity 0.52 m above the ground, 61% of the weight on the front axle (front-wheel drive).
- **Suspension:** one ray cast per wheel from the wheel's top mount, spring + damper
  (bump and rebound separately) + anti-roll bar per axle. Wheel load `Fz` comes from the spring force.
- **Tyres:** simplified Pacejka "magic formula" `F = D·sin(C·atan(B·x − E·(B·x − atan(B·x))))` for
  lateral force from slip angle and longitudinal force from slip ratio; combine them with a friction
  ellipse; peak friction falls slightly with load (load sensitivity). Use relaxation length so the car
  is stable at low speed and parked.
- **Drivetrain:** torque curve from cars.json, rev limiter, 5-speed gearbox (automatic and manual
  modes, shift time 0.25 s), clutch for standing starts, open differential to the front wheels,
  engine braking.
- **Brakes:** front/rear bias 70/30, ABS toggle. **Aero:** drag `½·ρ·Cd·A·v²` with Cd·A ≈ 0.70 m²,
  rolling resistance 0.013.
- **Assists (all optional, each 0–5 or on/off):** traction control, stability control, ABS,
  counter-steer assist.
- **Visuals from physics:** wheels spin from wheel angular velocity, body rolls and pitches from the
  suspension, brake lights on when braking, reverse lights in reverse.

## 4. Cameras

Switch with `C` (keyboard) or the gamepad's "view" button; look left/right/back with Q/E/X or the
right stick.

- **Cockpit:** at `driver_eye_gltf`, field of view 60° (Tune panel 45–75°). Head motion: lean a little
  against lateral G (≤ 2°), pitch with braking/acceleration (≤ 1.5°), and turn the view slightly into
  the corner in proportion to yaw rate. The interior must be visible and lit (environment map + a soft
  fill light inside the car).
- **Chase far / chase near:** spring-damped follow with a little yaw lag, field of view widens with
  speed.
- **Bumper/hood:** fixed to the body, no head motion.
- **Showroom:** orbiting turntable on the car-select screen.

## 5. Drivers

Each car can carry a driver: a rigged human in a racing suit and helmet, seated at the driver's seat.
Hands are placed on the steering wheel rim at 9 and 3 o'clock and follow its rotation with a two-bone
IK per arm (shoulder–elbow–wrist); past ±120° of wheel rotation one hand lets go and re-grips
(hand-over-hand). Driver models come from `assets/drivers/` (original or CC0/CC-BY models only; see
`docs/RESOURCES.md`). Until a model exists, keep the system behind a `drivers` setting that is off.

## 6. Track and world

- Milestone track: a flat test pad (400 m × 400 m) with cones.
- Main track: an original circuit, about 3.5 km, built from a closed Catmull-Rom spline
  (`src/track/`): asphalt road 12 m wide with PBR textures (repeat along the road, anisotropic
  filtering), white edge lines, red/white kerbs at the apexes, grass and gravel run-off, steel
  barriers and tyre walls with Rapier colliders, instanced trees, a start/finish gantry and a pit
  straight. Elevation changes of up to 15 m.
- Sky and light: an outdoor HDRI from Poly Haven for reflections and ambient light, plus one sun
  (directional light) with cascaded or fitted shadows.
- Lap timing with sectors, best lap saved in `localStorage`, ghost car of the best lap.

## 7. Graphics

- `WebGLRenderer` with `ACESFilmicToneMapping` (or AgX), `SRGBColorSpace` output, physically based
  materials. Car paint uses the clearcoat that the GLBs already carry.
- Optional post-processing, off on Low: SMAA or FXAA, subtle bloom, ambient occlusion.
- Quality presets Low / Medium / High (see `AGENTS.md` for the GTX 750 Ti target), FPS counter on F3.

## 8. HUD and menus (DOM)

Our own clean design: speed (km/h), rev bar, gear, lap, lap time, best lap, delta to best, mini-map.
Screens: title → car select (turntable, specs from cars.json) → track select → race → pause
(restart, camera, assists, back to menu) → results. Settings: controls, assists, graphics, audio.

## 9. Audio

Engine sound from 2–4 recorded loops cross-faded by rpm and throttle, pitch by rpm; tyre squeal by
slip; wind by speed; gear shift and collision sounds. Only CC0/CC-BY recordings (`docs/RESOURCES.md`).

## 10. Tune panel (`public/tuning.json`)

OhMyGame's Tune panel reads this file. Format:

```json
{
  "schemaVersion": 1,
  "values": [
    { "id": "steer.speed", "label": "Steering speed (lock/s)", "value": 3.0, "min": 0.5, "max": 6, "step": 0.1 },
    { "id": "steer.highSpeedLockDeg", "label": "Lock at 180 km/h (deg)", "value": 7, "min": 2, "max": 20, "step": 0.5 },
    { "id": "steer.countersteer", "label": "Counter-steer assist", "value": 0.3, "min": 0, "max": 1, "step": 0.05 },
    { "id": "tyre.grip", "label": "Tyre grip", "value": 1.0, "min": 0.6, "max": 1.4, "step": 0.01 },
    { "id": "brake.bias", "label": "Brake bias front", "value": 0.7, "min": 0.5, "max": 0.85, "step": 0.01 },
    { "id": "cam.fov", "label": "Cockpit field of view", "value": 60, "min": 45, "max": 75, "step": 1 },
    { "id": "cam.headMotion", "label": "Cockpit head motion", "value": 1.0, "min": 0, "max": 2, "step": 0.05 },
    { "id": "assist.abs", "label": "ABS", "value": true }
  ]
}
```

Read it with `fetch` (not `import`), and expose `window.__OHMYGAME_TUNING__ = { set(id, value) }` that
applies a value immediately.
