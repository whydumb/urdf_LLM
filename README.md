# KickShift

[**Launch the 3D demo**](https://kickshift.vercel.app/) · [**Simulate 136 motions**](https://kickshift.vercel.app/motions) · [Edit a kick in Motion Studio](https://kickshift.vercel.app/studio?soccer=touch-r) · [한국어 가이드](docs/README.ko.md)

**Can 3 cm make a robot miss?** A DARwIn-OP humanoid lines up a short pass for a ball 115 mm ahead. Move the ball to 145 mm and the fixed swing misses. Give the planner the new position and the same robot sends the ball **8.7 cm forward in 0.6 seconds**.

[Download the offline 3D replay](https://github.com/whydumb/urdf_LLM/raw/refs/heads/main/public/agent-test/darwin-soccer.html) · [Experiment notes](walk-lab/soccer/README.md)

[![Two synchronized MuJoCo replays of the right-foot short pass. The fixed swing misses and the adjusted swing moves the ball 8.7 cm.](docs/kickshift.gif)](https://kickshift.vercel.app/)

## Try the experiment

1. Open [KickShift](https://kickshift.vercel.app/) in a WebGL 2 browser. The downloadable HTML also includes all 60 primary replays for offline use.
2. Pick **Short pass → Right → 145 mm**. In **Split** view, the two plans share a clock and camera. Switch to **Side** and slow playback to **0.25×** to inspect the strike.
3. Change the position to **115 mm**. Both plans now use the same swing. Try a driven pass or a feint to see how the travel distance changes.

## What changed

The adjusted plan shifts the kicking foot along the forward axis before the swing. It uses one estimate of the starting ball position. Both runs keep the same controller gains, timing and simulated ball. MuJoCo computes the contact and the resulting ball motion.

| Simulation conditions | Fixed swing | Adjusted swing | Data |
| --- | ---: | ---: | --- |
| 3 motions × 2 feet × 5 ball positions | 26 / 30 | 30 / 30 | [60 runs](public/agent-test/soccer-results.csv) |
| 4 intermediate positions with ±5 mm estimation error and 8 mm lateral offsets | 40 / 48 | 48 / 48 | [96 runs](public/agent-test/soccer-offsets.csv) |

All four primary misses happened on short passes at 135 and 145 mm. **Longer kicks passed the threshold in both modes.** The adjustment also narrowed the range of driven-pass distances from 14.1–28.2 cm to 18.4–25.5 cm.

The test requires at least 50 mm of forward travel with at most 30 mm of lateral drift at 0.60 s after motion onset, no fall and no detected self-overlap. Each setup runs once per mode. These counts describe deterministic simulations. Camera-based tracking, pass reception and physical hardware remain untested.

## Motion Lab

[**Run a DARwIn-OP motion**](https://kickshift.vercel.app/motions) · [Wave](https://kickshift.vercel.app/motions?motion=waving_with_both_hands) · [Turn left](https://kickshift.vercel.app/motions?motion=45_degree_left_turn_from_idle) · [Walk and stop](https://kickshift.vercel.app/motions?motion=walking_to_standing_idle)

[![Motion Lab showing the YMCA motion, a searchable library and balance controls](docs/motion-lab.png)](https://kickshift.vercel.app/motions)

Pick any of 136 retargeted motions across seven categories. Search in Korean or by English file name. A Web Worker runs MuJoCo WASM in the browser with the same DARwIn-OP model and controller as [walk-lab](walk-lab/README.md). Try 100%, 50% or zero balance feedback to rerun the motion. The speed control only changes playback. The timeline includes one second to enter the motion, one to return to stance and 1.5 seconds of settling.

The six soccer references are available separately in [the kick comparison](https://kickshift.vercel.app/). **동작 편집** opens the selected reference in Motion Studio. Saved edits stay local to the editor. Motion Lab simulates the original tracks.

## Motion Studio

![KickShift split view with the two kicking plans, selectable motions and ball positions](docs/kickshift.jpg)

On the hosted site, **Motion Studio** opens the nominal 115 mm reference for the selected kick. Edit joints and keyframes, save a local copy, and export JSON or a PNG. The recorded experiment stays unchanged. The editor also supports the original DARwIn library, Unitree G1 and local URDF files with their meshes.

## Run locally

Use Node.js 22 and a WebGL 2 browser. The replay and editor require no API key.

```sh
git clone https://github.com/whydumb/urdf_LLM.git
cd urdf_LLM
npm ci
npm run dev
```

Open [KickShift](http://127.0.0.1:13685/agent-test/darwin-soccer.html), [Motion Lab](http://127.0.0.1:13685/motions), [Motion Studio](http://127.0.0.1:13685/studio?soccer=touch-r) or the [original viewer](http://127.0.0.1:13685/). The optional AI features in the original viewer use separate server configuration.

### Reproduce the trials

```sh
npm ci --prefix walk-lab
npm run soccer
node walk-lab/soccer/offsets.mjs
npx tsx --test tests/motion.test.ts tests/motion-lab.test.mjs tests/soccer.test.mjs
```

| File | Purpose |
| --- | --- |
| [plan.mjs](walk-lab/soccer/plan.mjs) | Six original motion tracks, leg IK, ZMP and center-of-mass correction |
| [trial.mjs](walk-lab/soccer/trial.mjs) | MuJoCo sphere contact, 2 ms simulation steps and 8 ms balance feedback |
| [benchmark.mjs](walk-lab/soccer/benchmark.mjs) | Paired trials, collision checks, CSV export and 50 Hz replay data |
| [replay.mjs](walk-lab/soccer/replay.mjs) | Synchronized Three.js playback and timeline controls |
| [Studio](src/app/studio) | Joint editing, local storage and motion export |

### Build the public site

```sh
npm run build:site
```

The [Vercel configuration](vercel.json) publishes only the static files in `dist/`. It serves KickShift at `/`, Motion Lab at `/motions` and Motion Studio at `/studio`. The original Next.js viewer and its API routes stay in the source tree for local use. Run `npm run build` to build that app.

## Credits

KickShift is an independent experiment built in `whydumb/urdf_LLM`. It uses [Three.js](https://threejs.org/), [MuJoCo WASM](https://github.com/zalo/mujoco_wasm), [URDF Loader](https://github.com/gkjohnson/urdf-loaders) and the repository’s [walk-lab](walk-lab/README.md). The original viewer also uses [USD Viewer](https://github.com/needle-tools/usd-viewer).

[MIT license](LICENSE) · Model assets and third-party components retain their respective licenses.
