# The launch film (52.8 seconds, 1920 x 1080, 60 frames a second)

Made from the running demo (`pnpm workspace:demo`), a made-up company with prepared answers; the film says so on every frame. The pump is a drawing. Nothing else on screen is invented.

- `film2.html`: every scene as a function of time (`show(frame)`), 100 beats a minute. `path.js`: the camera's road through the town, shared by the 3D shots and the lines and labels on top.
- `ui.mjs` photographs the question and the answer; `town60.mjs` / `shoot.sh` shoot the town; `comp2.mjs` renders the frames; ffmpeg joins them with the sound.
- `wf/film.js`: which sound falls on which beat (made with the motion-reel skill: `beats.py --synth --bpm 100 --tonic D --mode dorian --flavor house --drop 6`, `sfx.mjs`, `mix.mjs`). No licensed music.
- Paths inside point to a scratch folder: change them before a new shoot. Fonts are those in `apps/front/fonts`.

**Before it is used:** say in the caption that the numbers are made up. Change the "not live AI" line only after the same question was answered by real AI.
