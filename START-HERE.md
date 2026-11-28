# Daily Driver Racing — start here

A realistic driving game you build with your local model. The cars are ready; the code is written by
the agent, one milestone at a time.

## Which tool: OhMyGame

Use **OhMyGame**. Its agent *is* OpenCode with your Strata model (`strata/smart`), so you get the same
coding power, plus three things a racing game needs:

- a live preview of the game next to the chat,
- `game_use`: the agent drives the car itself and looks at screenshots, so it can see a broken camera
  or a car that spins,
- the **Tune** panel: sliders for steering speed, grip, brake bias and cockpit view while you drive.

OpenCode alone works too (open this folder, same model, same prompts), but it cannot see the game.

## Start

1. Strata must be serving (it is: `smart` is loaded).
2. Open **OhMyGame** (Desktop icon).
3. Home → **Choose project** → pick this folder `~/Desktop/DailyDriverRacing` → type **Web game**.
4. Check the model: Settings → Agents → OpenCode, model `strata/smart`, reasoning high.
5. Paste the **Start prompt** from the top of `docs/PROMPTS.md`. The agent works through all
   milestones on its own and keeps `docs/PROGRESS.md` up to date. If it stops, or the chat gets too
   long, open a new chat and paste the Start prompt again: it carries on where it left off.
   Use the **Fix prompt** when something breaks.

## What is in the folder

| Path | What |
|---|---|
| `AGENTS.md` | Rules the agent reads automatically (stack, asset rules, GTX 750 Ti limits, testing). |
| `docs/GAME_SPEC.md` | The design: steering pipeline, physics, cameras, cockpit, track, graphics. |
| `docs/PROMPTS.md` | The six milestone prompts + a fix prompt. |
| `docs/RESOURCES.md` | Links: textures, HDRIs, sounds, drivers, paid car models, physics references. |
| `docs/previews/` | Pictures of each car outside and from the driver's seat. |
| `assets/cars/` | The four cars, game-ready GLB files + `cars.json` (sizes, wheels, engine, gears). |
| `assets/downloads/` | The original downloads, untouched. |
| `CREDITS.md` | Who made the models (CC BY 4.0 needs credit). |

## The cars

| Car | Model used | Note |
|---|---|---|
| Dacia Logan 1st gen | 1st-gen Logan, metallic blue, interior | Renault badge (same car as the Dacia) |
| Renault Mégane II | Mégane II **sedan** 2006, red, interior | No free Mégane II CC exists; paid one in RESOURCES |
| Ford Focus Mk1 | Focus Mk1 **sedan**, interior | Stand-in for the estate; its steering wheel can't turn yet |
| Mazda 3 2006 | Mazda 3 BK 5-door, purple, full interior | — |

## Be realistic

Your local model can build a good-looking, well-driving browser game, step by step. It will not match a
big studio's console game, and your GTX 750 Ti (2 GB) limits detail: keep textures at 2K and use the
Medium preset. Expect to use the Fix prompt often.
