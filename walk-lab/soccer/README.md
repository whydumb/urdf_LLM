# DARwIn-OP passing trials

An independent simulation study in [urdf_LLM](../../README.md). Can a small change to foot placement recover short passes that miss when the ball starts farther downfield?

Open [the standalone replay](../../public/agent-test/darwin-soccer.html) locally in a current WebGL 2 browser. Pick **Short pass → Right → 145 → Side**. Switch between **Fixed** and **Adjusted**. The orange timeline marker jumps to the strike window. Each trajectory is a recording of a separate MuJoCo run. The results button exports the primary table.

## What changed

The controller uses the same stance, feedback gains, kick timing and simulated robot for both runs. The fixed reference assumes x = 115 mm. The adjusted plan translates the active swing by the difference between the estimated x and 115 mm, smoothly returning to the original foot position. The forward sole reference is capped at 106 mm. The plan receives one x estimate before motion starts. It does not detect or track the ball.

[plan.mjs](plan.mjs) generates six 50 Hz motions from foot paths, head and arm counter-movements, and a weight transfer onto the support foot. The feint adds a preparatory shift and head turn. The solver uses the repository's leg IK, a cart-table ZMP inversion and iterative whole-body center-of-mass correction. It uses no source motion clips.

The robot model comes from [darwin.xml](../../public/mjcf/darwin/darwin.xml). The free sphere has a 43 mm radius and 90 g mass. The friction parameters are assumptions for this experiment. The ball moves through MuJoCo contact. The feedback tick is 8 ms and the simulation step is 2 ms. Each run adds one second of blending on either side of the motion and one second of final hold.

## Results

Each cell is a count of distinct deterministic setups. Every setup runs once per mode.

| Motion | Fixed | Adjusted | Fixed travel range | Adjusted travel range |
| --- | ---: | ---: | ---: | ---: |
| Short pass | 6/10 | 10/10 | 0–11.9 cm | 7.6–10.5 cm |
| Driven pass | 10/10 | 10/10 | 14.1–28.2 cm | 18.4–25.5 cm |
| Feint and pass | 10/10 | 10/10 | 6.6–19.9 cm | 16.5–18.5 cm |
| **Total** | **26/30** | **30/30** | | |

- [Primary sweep](../../public/agent-test/soccer-results.csv) covers three motions, both feet and five ball centers at x = 105, 115, 125, 135 and 145 mm. The origin is the initial torso projection. The lateral offset is 53 mm toward the kicking foot. Only the short pass missed the criterion, on both feet at 135 and 145 mm. For the right foot at 145 mm, forward travel went from zero to 87.25 mm.
- [Offset sweep](../../public/agent-test/soccer-offsets.csv) uses four intermediate x positions of 110, 120, 130 and 140 mm. Each position has two paired perturbations with a ±5 mm x estimation error and an 8 mm lateral displacement in either direction. The sign pairing alternates with x. Fixed passed 40/48 and adjusted passed 48/48. The fixed plan ignores the estimate. These are selected perturbations, not a full grid of independent errors.
- Simulated fall counts were zero in both sweeps. These runs do not estimate real-world success probability. Even when both modes pass, adjustment can shorten travel at close range.

A pass requires at least 50 mm of forward travel and no more than 30 mm of absolute sideways drift measured 600 ms after the first horizontal ball speed above 0.02 m/s. The onset must be after 2.5 s. A fall or detected self-overlap fails the run. Blank onset and zero travel indicate no detected motion. Peak speed is horizontal. The benchmark checks this clearance criterion only. It does not score pass reception or goals.

A fall is flagged if torso tilt exceeds 50° or base height drops below 150 mm. The maximum recorded tilt was 11.0°. The gravity simulation limits leg contacts to the ground and ball. The separate [self-collision check](../motion/collide.mjs) checks reference poses, command targets and measured joints with overlapping hip and ankle housings excluded. It samples targets and measured poses every 8 ms. Contact model, actuator limits, sensing and timing have not been calibrated against a physical robot. These files are for simulation and teaching.

## Reproduce

Run from the repository root with Node.js 22.

```sh
npm ci
npm ci --prefix walk-lab
npm run soccer
node walk-lab/soccer/offsets.mjs
npx tsx --test tests/motion.test.ts tests/soccer.test.mjs
npm run dev
```

The main command regenerates the six reference motions, catalogue, primary CSV, compressed recordings and HTML. The offset sweep regenerates its own CSV. After changing the viewer alone, run `node walk-lab/soccer/build.mjs` with the local recordings cache present.

[Soccer Lab](http://127.0.0.1:13685/agent-test/darwin-soccer.html) opens [Motion Studio](http://127.0.0.1:13685/studio?soccer=touch-r) on the corresponding 115 mm reference track. Studio edits joint angles and timing. Torso, ball and contact simulation are shown only in the replay. Studio edits are local and never overwrite a measured run.

The JSON files under `public/agent-test/motions/soccer-*.json` follow the repository's walk-lab format. They contain reference joint angles, torso pose, sole poses, support flags and center-of-mass references. They are loaded by the DARwIn-OP library and gravity console. The standalone HTML embeds the repository's simplified robot geometry and recorded body transforms. It makes no network requests when opened from disk.
