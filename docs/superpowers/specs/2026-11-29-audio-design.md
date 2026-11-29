# Audio — design

Date: 2026-11-29 · Status: **approved** (user "I'm logged in" → originals path, my calls accepted) · Area: milestone 6 audio (GAME_SPEC §9) + police-chase sound

## Intent and why

The game is silent: driving, racing and the police chase all happen without a sound. This design
finishes the audio half of milestone 6: engine, tyres, wind, shifts and collisions per the spec,
plus everything the chase mode grew since the spec was written — sirens, countdown, bust/win cues,
nearby AI car sound, UI clicks. The user decided the source: **take sounds from freesound.org,
and where a file doesn't fit, edit it (pitch/EQ/loop/denoise) to fit each car reliably**.

## Decisions made with the user

- Sounds come from Freesound; editing to make them fit each car is expected and welcome.
- AGENTS.md licence rule applies: CC0 preferred, CC-BY credited in CREDITS.md, no NC/ND.
- Engine sound: recorded loops cross-faded by rpm and throttle with rpm pitch (spec §9), per car.
- Chase additions included: sirens (player + AI), countdown beeps + GO horn, bust/win stingers,
  AI engine/tyre/crash audio for nearby cars, UI sounds.
- **My call, flagged for approval: no music.** The spec has no music; the game is a driving
  simulation where the engine is the soundtrack. A menu theme can be added later as its own ask.

## Goals

- Each of the 6 cars has an audible character: the dCi diesel cop Logan growls low and clattery,
  the Mazda 2.0 revs higher and cleaner, the race Logan is loud, the three 1.6 sedans sit between —
  achieved by pitch/EQ/gain editing of shared source loops, driven by a per-car audio table.
- Cockpit vs chase view sound believable: cockpit = muffled + body-conducted; chase = full exterior.
- Sirens: yours toggles (V), AI cops wail when actively chasing near; a cop can be heard coming
  from behind before you see it.
- 15-car chase keeps ≥60 fps on the GTX 750 Ti and runs glitch-free on mobile (voice caps).
- Full licence hygiene: every shipped file traceable to a Freesound sound id + author + CC licence.

## Non-goals

- Music of any kind (see my call above).
- Per-car original dedicated engine recordings (we edit shared source loops; 6 matching real
  engine recordings on Freesound for these exact models is a lottery, and the user chose editing).
- Doppler shift, surface-specific tyre audio (asphalt only), gear whine, pedestrians, radio.
- A full settings screen (the menu gets a small audio row; a settings screen is a separate feature).

## Anti-goals

- One identical engine for all six cars.
- Audio that stutters on tab-switch, on resume, or when the chase adds cars (voice cap discipline).
- Loops you can hear re-start mid-bar.
- Using an NC/ND sound, or shipping a file whose Freesound id/author we didn't record.

## Constraints

- No sudo, no pip on this PC: editing toolbox = static **ffmpeg via the npm `ffmpeg-static`
  devDependency** (verified working) + Node/Python stdlib for analysis.
- Freesound originals: **the user logged into Freesound in the browser panel** (verified:
  "Download sound" link is live) → **primary acquisition is the original WAV via the panel**;
  the public HQ preview MP3s (44.1 kHz stereo, verified downloadable by curl) are the automatic
  fallback per file if a panel download fails. First build task locates where panel downloads land.
- Shipped audio budget ≈ 4 MB total (`.ogg`), decode at load, ≤ ~10 audio voices running.
- Build must stay plain TS + Vite; audio files live in `public/assets/audio/`; dev scripts in
  `tools/audio/`; raw downloads cached in `assets/downloads/audio/` (never re-fetched).

## Approaches (sourcing) — considered and chosen

1. **Freesound HQ previews + ffmpeg editing (chosen).** Works today, no account, licence metadata
   readable on each sound page. Trades raw fidelity for practicality; EQ/denoise hides preview
   artefacts for game levels; easy upgrade path to originals.
2. Original WAVs via a logged-in browser-panel session — better quality, needs your account login
   and manual download clicks per file; slow; kept as the upgrade path, not the start.
3. OhMyGame `generate_audio` — last resort for a gap Freesound cannot fill (e.g. a siren that
   matches a European two-tone wail exactly, if the search fails). Costs credits, ownership clean.

## The how, parts decided

### Asset pipeline (`tools/audio/`, Node + ffmpeg-static)

- `manifest.json`: one entry per source sound — Freesound id, page URL, title, author, licence
  (recorded from the page), preview URL, target game uses, chosen segment, per-use edits.
- `fetch.mjs`: curl the HQ previews once into `assets/downloads/audio/` (+ save the page HTML as
  licence evidence).
- `build.mjs`: ffmpeg pipeline per output: trim → highpass/lowpass/EQ → denoise (`anlmdn`) →
  **seamless loop** (autocorrelation over the trimmed segment finds the period, ffmpeg
  `acrossfade` overlap) → `loudnorm` to a target level → encode `.ogg` mono (loops) / stereo
  (one-shots) at 44.1 kHz.
- Emits `public/assets/audio/manifest.json` (file → source id, author, licence) which
  generates the CREDITS.md section.
- The scripts are re-runnable; every shipped `.ogg` is reproducible from the manifest.

### Runtime (`src/audio/audio.ts`, WebAudio through THREE.AudioListener on the drive camera)

- **Player engine**: two layers — `cruise` (part throttle) and `wot` (full throttle) seamless
  loops; `playbackRate = clamp(rpm / refRpm)` (smoothed ~40 ms so pitch never zippers), crossfade
  by throttle (0.15 s), per-car `pitch`/`gain`/`lowpass` from a `cars.json` `audio` block
  (idle rpm, ref rpm, diesel flag, pitch trim). Cockpit: lowpass + body-conduct gain; chase:
  exterior mix. Starter + stall from one recorded crank, pitched per car.
- **AI engines**: `PositionalAudio` per AI car using shared `ai_cruise`/`ai_wot` loops, pitched by
  the same per-car table; only the nearest **4** AI cars are voiced (assigned by distance, 2 s
  fade in/out when slots change); distance attenuation per camera position.
- **Tyres**: one squeal loop, gain = player slip (wheel spin vs vehicle speed from the vehicle
  model, already computed); AI squeal only within ~30 m and only when slipping.
- **Wind**: stereo noise loop, speed → gain + lowpass; extra muffle in cockpit.
- **Sirens**: European two-tone wail loop. Player: **V toggles** siren + existing light bar
  (cop side). AI: auto-on when assigned target within ~120 m, nearest 2 voiced. Siren ducks the
  engine bus slightly (sidechain by gain, no fancy API).
- **One-shots**: gear upshift blip + downshift rev blip (pitched by rpm drop/rise), crash
  light/medium/heavy by impact km/h (crash.ts already reports kind + impact), tree/pole fall
  thuds, countdown 3/2/1 beeps + GO horn, bust / win / escape stingers, more-police-joined siren
  swell, UI: menu move / select / back / map+mode change / drive-start.
- **Buses & control**: master ← {engine, world (AI + sirens + tyres + wind + crash), ui, race}.
  Menu row **Sound**: master + engine + world + UI sliders (persisted `localStorage`) and a mute
  button. Global **B** toggles mute in menu and while driving — **not M**: M is already the
  map-switch key in the showroom (checked against the live key list). The mobile top row gets the
  mute button too. Tune panel ids: `audio.siren.gain`, `audio.cockpit.muffle`,
  `audio.engine.pitch` (global trim).
- **Lifecycle**: AudioContext created/resumed on the first user gesture (drive click / keypress);
  on tab hide → suspend, on show → resume; HMR-safe (one context, guard re-imports); mobile tap
  resumes like desktop.
- **Bridge**: `snapshot().audio = { ctx, master, voices[], engineRpm }` for playtests.

### Hooks (integration points, checked against current code)

- `src/audio/audio.ts` is a new module; `main.ts` creates it, owns the AudioListener + context
  lifecycle, the Sound menu row, B-mute, and UI sounds; `drive.ts` calls `audio.driveFrame(dt,
  vehicleState, cameraMode, slipData)` per frame (engine/tyres/wind); `session.ts` calls
  `audio.raceEvent(...)` for countdown beeps, GO horn, bust/win/escape stingers, siren swell on
  reinforcements; `traffic.ts` contributes its cars to the AI voice-assignment list.
- THREE requires `listener.update(matrixWorld)` after the drive camera update each frame.
- AI voice assignment reuses the existing per-frame `sync(alpha, camPos)` pass (distance known).
- No game logic may depend on audio: every hook is fire-and-forget with guards; audio off/muted
  must leave gameplay identical (AGENTS rule: the playtest bridge keeps working).

### Cars (six)

Shared source pool: 2–3 petrol idle/driving loops + 1 diesel loop + 1 high-rev loop for the race
Logan (all CC0 on Freesound; shortlist at build time), edited per car:
`logan` 1.6 8V (base), `megane`/`focus` 1.6 16V (lighter, +pitch), `mazda3` 2.0 (higher-rev,
cleaner), `logan_police` **diesel** (low, clattery), `logan_race` (loud WOT, sharper).
`cars.json` gains an `audio` block per car (idle_rpm, ref_rpm, pitch, gain, diesel, interior
lowpass); values tuned against the engine's redline already in the file.

## Acceptance

- Human listens (agent cannot hear): each car distinct, idle loop seamless ≥60 s, cockpit mix sane,
  siren audible before visible. The agent verifies numerically: loop autocorrelation score,
  loudnorm targets met, `playbackRate` tracks rpm in the bridge snapshot, voice count ≤ 10 with
  14 AI cars, fps unchanged in a chase playtest, M/sliders persist, mobile resume works.
- `npm run build` clean; CREDITS.md lists every shipped sound (title, author, licence, URL);
  audio total ≤ ~4 MB.

## Left to the builder

Exact source selections (shortlist scored by duration/quality/licence at fetch time), idle-rpm
numbers, siren variant choice among found CC0 loops, the exact fade/voice-cap constants (given
above as starting points), beep synthesis fallback for the countdown if no good CC0 beeps
(a 20 ms WebAudio sine beep is in-spec clean and tiny).

## Change, 2026-11-29 (user: "realistic engine sound for each car based on their engine, as accurate as possible")

The "two shared loops edited into six characters" call is replaced. Each car now has its own rpm bank cut from
recordings of its own engine or the closest engine family (see `tools/audio/engines.json` and PROGRESS.md
"Audio"): a YIN + Viterbi firing-frequency tracker finds where a recording passes each rpm, the stretch is
resampled to a constant firing frequency at exactly that rpm and cut on whole firing cycles (seamless by
construction), and every grain is verified by measuring its pitch. In game the two nearest grains cross-fade
by log-rpm at playbackRate = rpm / grainRpm, on-throttle and overrun layers mixed by load. Engine traits a
recording cannot follow are modelled per engine: K9K dCi combustion knock gated at the firing rate and a
lagging VGT turbo (whistle + intake rush), Logan Cup overrun crackle, rev-limiter fuel cut on every car.
