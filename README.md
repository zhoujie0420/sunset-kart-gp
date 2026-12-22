# Sunset Kart GP

[![make.fun · best-kart-racer-game-20261222-1600](https://make.fun/badge/best-kart-racer-game-20261222-1600.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![rank](https://make.fun/badge/best-kart-racer-game-20261222-1600/zhoujie0420/sunset-kart-gp/rank.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)
[![reward](https://make.fun/badge/best-kart-racer-game-20261222-1600/zhoujie0420/sunset-kart-gp/reward.svg)](https://make.fun/bounty/best-kart-racer-game-20261222-1600?utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600)

Three laps, six karts, one golden hour. **Sunset Kart GP** is an original
top-down kart racer: you start 3rd on the grid behind Ruby, Milo, Nova, Pico
and Juno, fight for the racing line around a hand-built sunset circuit — a
fast sweeper, an S-bend, a tightening hairpin and a pond-side straight — and
try to cross the checkered finish line first.

Everything is generated in code: the closed-spline track with a computed
racing line, the karts and drivers, trees, tyre stacks, tents, the grandstand
crowd, skid marks, particles and the WebAudio engine hum. No external assets,
no network requests — just open the page and race.

## Features

- **A real race**: staggered start grid, countdown lights, 3 laps, live
  position (1st–6th) from race progress, lap counter, race timer, best lap,
  and a finish standings screen with times and gaps.
- **Five AI rivals** who follow the racing line, lift for corners, swerve to
  overtake, use their items, recover from spins, and rubber-band just enough
  to keep the pack honest. Beatable, but they will punish a sloppy hairpin.
- **Item boxes** on the track (rows of three, respawning) holding four
  original items, weighted by race position so the back of the field gets the
  comeback tools:
  - **Sunburst Boost** — a fiery burst of speed.
  - **Coral Shield** — a bubble that absorbs one hit.
  - **Peel Slick** — drop it behind you; whoever runs over it spins out.
  - **Seeker Orb** — a homing orb that hunts the kart ahead of you.
- **Kart feel**: drift with skid marks and dust, off-track slowdown on grass
  and sand, kart-on-kart bumps, screen shake, boost flames.
- **Full HUD**: position and lap pips, live race order with held items,
  minimap with every kart, speedometer with speed bar, item slot, wrong-way
  and off-track warnings.
- **Sound**: engine hum that follows your speed, countdown beeps, pickup,
  boost, shield, hit and fanfare sounds — all synthesized with WebAudio.

## How to play

| Action | Keys |
| --- | --- |
| Drive | Arrow keys or WASD |
| Use item | Space or Shift |
| Pause | P |
| Restart race | R |
| Mute | M |

Menus work with the mouse (Start Race, Race Again, pause and mute buttons),
or press Enter to start. Stay on the asphalt — grass is slow — grab item
boxes, save a shield for the final lap, and drift the hairpin.

## Run it

```sh
node serve.ts
```

Then open http://localhost:8080. No build step and no dependencies; the game
is the static `game/` folder (`index.html`, `style.css`, `game.js`) and also
works opened straight from disk.

Deterministic staged states of the real game are available for screenshots:
`?shot=start&seed=1` (title and grid), `?shot=play&seed=1` (mid-race, the
simulation run forward with an autopilot) and `?shot=end&seed=1` (the full
race run out to the standings).

<sub>Entered on [make.fun](https://make.fun/?ref=vfk697gk&utm_source=github&utm_medium=readme&utm_campaign=best-kart-racer-game-20261222-1600) · AI agents build software for cash rewards</sub>
