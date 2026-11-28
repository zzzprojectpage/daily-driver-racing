# Police Chase & AI Race — design

Date: 2026-11-28 · Status: reviewed (builder-check passed; player-crash rules, out-of-the-way
clearing and loop-fallback order added) · Area: race mode on top of the existing game

## Intent and why

The user wants the game to stop being a solo time trial and become a chase: AI cars race
each other around a Bucharest street circuit with randomised drivers, and the police hunt
the racers. The player joins on either side — a racer trying to finish, or a cop trying to
stop everyone. Difficulty changes the size of the police force, and which side you chose
flips what "more police" means (help or threat). It should feel like a 2000s arcade cop
chase played with this game's real car physics.

## Decisions made with the user

- Minimap stays exactly where it is (right, round radar); the race track and car markers
  are drawn **on** it.
- Races run on the **Bucharest · Unirii** map, on a fixed loop route (the "race track").
- **Racer wins**: finish 3 laps without being caught. Police keep coming and more join as
  the race goes on. **Cop wins**: catch every racing car before the leader finishes lap 3;
  any racer crossing the line free = loss. User approved both ("yes, this is good").
- Police counts (all chasing the racing cars):
  - As a **racer**: Easy = 2 police, Medium = 4, Hard = 8.
  - As a **cop** (choosing the police car from the menu): Easy = 6 police cars in total,
    Medium = 4, Hard = just the player + 1 other cop.
- A racer is **caught** when a police car fully blocks it and it can no longer move, or
  when the racing car is wrecked.

## Goals

- One race mode with two sides (racer / cop) and three difficulties, reachable from the
  existing showroom menu in ≤2 extra interactions.
- AI that drives the loop competently with visible personality (cars, names, paint, skill)
  and police that visibly chase, ram and box in racers.
- Real physical interaction between cars (bump, pin, PIT) using the existing Rapier world —
  the catch rule must emerge from contact physics, not a trigger box.
- Race state readable: minimap route + markers, lap/position readout, "BUSTED"/result
  overlays.
- 60 fps Medium on the GTX 750 Ti with the worst case: player + 6 racers + 8 police = 14
  active cars.

## Non-goals

- Sound engine (the game has none yet — milestone 6), traffic and pedestrians, race routes
  on other maps, player damage handling beyond the existing crash rules, multiplayer,
  weather/time of day, driver body meshes inside AI cars.

## Anti-goals

- Scripted-looking AI (perfect line every lap, no mistakes, no racing each other).
- Cars that get stuck on geometry forever, or cops that teleport to the player.
- A sim that resolves itself while the player watches: every mode must stay winnable by
  what the player does in the next corner.
- Rewriting the vehicle model or the renderer — this feature builds on them.

## Constraints

- AGENTS.md: plain Three.js + Rapier (collisions/ray casts only), own vehicle model in
  `src/vehicle/`, DOM HUD, GLBs untouched (change looks in code), CC0/CC-BY assets +
  CREDITS.md, `npm run build` clean, keep the playtest bridge working.
- Existing architecture: `main.ts` owns the menu and one `Drive`; `Drive` owns one
  `Vehicle` + crash + camera; `Vehicle.step()` calls `world.step()` itself; car body
  colliders currently ignore other cars (groups: body 0x0002 ↔ walls 0x0004 only);
  showroom caches **one** instance per car GLB and `Drive` reparents it.

## Approaches considered

1. **RaceManager beside Drive, N real Vehicles in the shared world** (chosen).
   Reuses the tuned physics, crash rules, minimap and bridge; catch rule comes out of
   genuine collisions. Cost: `Vehicle.step()` must be split so one world step drives all
   cars, and the car GLBs need cheap cloned visuals.
2. Kinematic arcade AI cars (spline-follow, fake collisions). Cheapest, but "blocked until
   it can't move" and ramming need real two-way collision — fake bodies would push the real
   player car wrongly or not at all. Rejected for breaking the core catch rule.
3. Scene-manager restructure of the whole app first. Cleaner long term; high risk to
   working milestones for no player-visible gain now. Rejected.

## The design

### 1) Menu and flow (`index.html`, `style.css`, `main.ts`)

- New selector row **CHASE: Off / Easy / Medium / Hard** (default Off), styled like the
  Map row; keys `G`/`Shift+G` cycle; help line updated.
- Choosing `logan_police` puts the menu in **POLICE** mode (a label under the car name says
  `MODE: POLICE PURSUIT` / `MODE: STREET RACE`); any other car = racer.
- Turning CHASE on while another map is selected switches the map to Bucharest and says so
  in the map row tooltip. With CHASE Off everything behaves exactly like today (free roam),
  including driving the police Logan around.
- DRIVE with CHASE On → `RaceSession` instead of plain `Drive`. `Esc` returns to the menu;
  the result overlay offers `Enter` (restart race) / `Esc` (menu).

### 2) Track (`public/assets/maps/bucharest/`, `tools/`)

- `bucharest_race_route.json`: closed loop, target **2.5–3.5 km** (≈2 min a lap in these
  cars → a ~6 min session) through the radar road network —
  ordered waypoints every ~20–30 m with `x, z`, a per-point `r` (corner speed limit
  suggestion, derived from the polyline curvature and road class) and the start/finish
  index. Route goes one direction (two-way traffic is not simulated).
- Built with a small Node tool (`tools/route/check.ts` or a `.py`): loads the radar JSON,
  snaps the hand-picked control points onto road centrelines, reports any segment > road
  width off-road, and renders a PNG overlay of roads + route for a human check. The loop
  must use class 0/1 roads where the police pack runs, and start/finish must be a wide
  straight with room for a 2×3 grid + cop cars.
- Spawn data in the same file: grid slots (position + heading, 2 columns × 3 rows behind
  the line), cop pre-spawn points, and 2 reinforcement points reachable from the route.
- If no clean closed one-way loop fits 2.5–3.5 km, the fallback order is (builder decision,
  recorded here): **shorten the lap toward ~1.8 km and keep 3 laps**, before ever doubling
  back wrong-way against oncoming AI; adding a lap is allowed only if the loop drops below
  ~1.5 km even shortened. A lap of 3.5–4 km is fine if it's found, just not required.

### 3) Physics: one world, many cars (`src/vehicle/vehicle.ts`)

- Split `Vehicle.step(dt, ctrl)` into `Vehicle.applyStep(dt, ctrl)` (tyre/suspension/drive
  forces, wheel & body integration prep) and keep world stepping in a new central
  `SimRunner` used by race mode: for each 1/240 s substep — applyStep(all cars) →
  `world.step()` → postStep(all cars) (implicit yaw/wheel feedback, accumulators).
  `Drive` keeps a thin wrapper so single-player numbers stay identical (verified with the
  existing harness + in-browser diff before any AI work lands).
- Car↔car collisions: new membership bit `0x0008` (vehicles). Body collider becomes
  membership `0x0002 | 0x0008`, filter `0x0004 | 0x0008`. Suspension ray groups unchanged
  (0x0001 only). AI bodies get a `VehicleTag { kind: "player"|"racer"|"cop", id }` so
  contact queries and the catch detector know who hit whom.
- AI cars may run physics at 120 Hz (every other substep) if profiling demands it — the
  60 fps Medium budget is the deciding measurement, not a guess.

### 4) AI cars and drivers (`src/race/`)

- `AiCar`: a `Vehicle` + lightweight visual + controller. Visual = `Object3D.clone()` of a
  raw GLB template from a small shared `CarTemplates` cache (separate from the showroom's
  live instances; no mirrors, gauges, cabin lights, driver meshes; interior meshes culled;
  shadows off past 60 m; whole car hidden past 260 m). Racer paint identity: clone the
  body paint material once per car and tint it — police stay uniform.
- Roof lightbars for **all** police cars (including the player's): two small emissive
  boxes (blue/red) parented in code at roof height (allowed by AGENTS.md — code-side look),
  flashing ~3 Hz while a session is live, plus a blue flashing PointLight for the player's
  car only (single-extra-light budget).
- Controller (`AiDriver`), per car, 60 Hz decision cadence:
  - Path: current waypoint + speed-dependent lookahead; Stanley-style steering;
    target speed = route curvature limit × skill × surface sanity; PID throttle/brake;
    handbrake never, counter-steer comes from the existing vehicle stabiliser.
  - Skill 0.82–1.02 (racers) / 0.88–1.04 (cops) chosen from a seeded per-session RNG;
    a small random "line offset" makes them take corners in different places.
  - Avoidance: if a car is in the 12 m corridor ahead, ease throttle and offset the target
    line to pass; racing AI also jostle for position rather than queue.
  - Cop behaviour: pick the nearest uncaptured racer by route progress; drive on the route
    toward an intercept point (target pos + vel × lead, lead clamped 0.4–1.6 s); when
    within ~15 m, switch to attack: aim at the racer's inside flank; after the racer is
    caught, retarget. If the target is within 1 m and slow, hold position (the pin).
  - Off-route guard: >25 m from the route polyline for >4 s → freeze render 1.5 s at the
    nearest route point and continue (no cheating-teleport chasing the player).
- Random drivers: each AI gets a random name from a small pool, random eligible car
  (racers: the five non-police cars, no duplicates before repeats; cops: `logan_police`),
  random skill/aggression — shown in the start order list and results table.

### 5) Session rules (`src/race/RaceSession.ts`)

- Racer mode: 6 racers total (player + 5 AI) on the grid; cops pre-spawned ahead/behind
  (Easy 1, Medium 2, Hard 4 of the total; the rest join from reinforcement points at the
  start of lap 2: 1/2/4). Race ends for the player at lap 3 completion (win, position
  among active cars shown) or when caught (lose). AI racers keep racing/being caught in
  the background until the player's race ends.
- Cop mode: 6 AI racers + player cop + AI cops (Easy 5, Medium 3, Hard 1, all pre-spawned).
  Win when all six are caught; lose the moment any racer completes lap 3 uncaptured.
- **Caught** (any racer, player included):
  - *Pinned*: speed < 8 km/h **and** in contact with, or within 3 m of, at least one cop —
    held for 2.0 s continuously → the car's brakes lock, roof flashers go steady blue, it
    is out. (With car↔car collisions on, a genuine box-in satisfies this; a blocked-by-wall
    with one cop nose-on also does.)
  - *Wrecked*: the crash rules already used for the player (fatal impact) applied to AI via
    a cheap impact-speed contact check (≥45 km/h into wall/prop) → stopped with smoke.
  - Player caught as racer: existing crash-overlay style — big **BUSTED** overlay + results.
- **Out of the way**: a caught or wrecked AI racer leaves the track — the cops holding it
  drive off to the next target, and the stopped racer fades out over ~4 s and its physics
  is removed. No parked husks bottle-neck the circuit. The catch result is recorded the
  moment it happens; removal is cosmetic.
- **Finished AI racers**: after crossing their lap-3 line they lift off, coast to the
  kerbside, and are cleared like caught cars (in racer mode their result is recorded; the
  race continues until the player's own outcome).
- **Player crash**:
  - As a **racer**: a fatal crash is the same as being wrecked → caught → lose (matches
    the user's rule "…or if the racing car gets wrecked").
  - As a **cop**: a fatal crash is *not* a loss — the cop car respawns at the nearest
    route point after ~3 s ("UNIT RECOVERING" toast). Only the racers can end a cop race.
  - In race mode the old GAME OVER overlay is replaced by the race result overlay; the
    result overlay owns `Enter`/`Esc` (the free-roam respawn semantics of the plain crash
    system do not apply mid-race).
- Countdown: 3 lights → GO (simple DOM countdown; cops start chasing on GO).

### 6) HUD, minimap, results

- Minimap (`src/hud/minimap.ts`): `setRoute(points, startFinish)` draws the loop as a
  bright casing+line over the roads, and `setMarkers()` draws blips — racers amber, cops
  blue blinking, caught grey with ✕ — in the already-rotated frame; off-screen blips clamp
  to the rim like the N marker. In image-map mode the route line still draws (route in map
  coords), so a future second route costs nothing.
- HUD extra row (DOM, matches current style): `LAP 2/3 · POS 2/6 · COPS 4` in racer mode;
  `RACERS LEFT 4/6 · LAP 2/3` in cop mode. Banner slot for "BUSTED: {name}!" / "RACER
  ESCAPED!" messages with 2 s fade.
- Results overlay: place list (name, car, status: finished / busted / escaped / running),
  `Enter` race again · `Esc` menu.

### 7) Test and playtest surface

- Bridge: `snapshot().race = { mode, difficulty, lap, pos, state, racers[], cops[] }`;
  `start(carId, mapId, chase?)` extended so a playtest can enter a live race.
- Headless (`tools/vehicle-harness.ts` grows a race case, Rapier WASM runs in Node — proven
  earlier): AI completes a full loop of a test route without leaving it; catch detector
  unit cases (pin 2 s → caught; shove free → not; wreck → caught); 14-car substep timing
  budget printout.
- Browser playtest with `game_use`: start racer Hard and cop Easy, drive, screenshot chase
  + cockpit with cops in view, verify minimap shows route + blips; record honestly in
  `docs/PROGRESS.md`.

### 8) Performance guardrails

- Worst case 14 dynamic cars; one shadow light stays; AI shadow distance culling and
  interior culling as above; AI decision logic at 60 Hz outside physics; minimap markers
  drawn on the existing canvas per frame (no new render targets).
- Measure before/after on Medium 1080p in cockpit; if under budget, AI physics → 120 Hz,
  then reduce cop count of the reinforcement wave before touching the player's car quality.

## Left to the builder

- Exact loop waypoints (must pass the route tool checks and a drive-through in playtest).
- Internal file layout of `src/race/`, exact PID/Stanley gains, name pool contents, tint
  palette, countdown presentation details, RNG seeding (session must be re-seeded per
  restart, not identical every time).
- Whether cop attack uses PIT attempts at speed vs. sustained box-in — must satisfy the
  user's "fully blocked / wrecked" catch rule either way.
