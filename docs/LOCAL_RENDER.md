# Local end-to-end render

The film pipeline is now wired from a manifest to HTML scene generation, browser capture, scene MP4s, final MP4 assembly, and audio mixing. **It has not been validated end-to-end in CI yet.**

Prerequisites: Node.js 20+, FFmpeg and ffprobe installed and on PATH, and Chromium. From the repository root:

```bash
npm install
npx playwright install chromium
npm test
npm run film:full
```

If you prefer a system Chromium executable, use `CHROMIUM_PATH=/usr/bin/chromium npm run film:full` (change path for your OS). Output: `build/final/moonlight-promise.mp4`.

Stages can be run separately:
```bash
npm run film:preview
npm run film:render
npm run film:assemble -- build/preview/timeline.json build/rendered build/final/moonlight-promise.mp4
```

Assembly re-encodes each shot into `<output>.parts/` and removes that directory when it finishes, whether or not the assembly succeeded. Set `HTML_ANIME_KEEP_PARTS=1` to keep the intermediate parts for debugging, for example `HTML_ANIME_KEEP_PARTS=1 npm run film:assemble -- build/preview/timeline.json build/rendered build/final/moonlight-promise.mp4`.

This renderer seeks the paused GSAP timeline to each exact 24 FPS frame and pipes screenshots into FFmpeg. Rendering 1,440 frames at 1920×1080 can take significant CPU time and disk space. Each scene must have a `data-composition-id="film"` root and a synchronous `window.__timelines.film` GSAP timeline. For reproducibility the renderer serves GSAP from the pinned local npm dependency rather than the CDN.

**Known limitations:** HTML/SVG preview art is deliberately basic, no TTS or music generation, no LLM-generated art, no scene QA, and no security sandbox for untrusted generated HTML. Only render trusted local scenes. The render/assembly path needs execution and visual review before production use.

## Audio

Scenes render and assemble silent. `film:mix` then adds the sounds listed in the manifest. Give a scene an `audio` list:

```json
{
  "seconds": 12,
  "logline": "Ren runs across the rooftop.",
  "audio": [
    { "file": "rain.wav", "gainDb": -12 },
    { "file": "ren-line.wav", "frame": 36 }
  ]
}
```

- `file` is a path inside the audio directory passed to `film:mix`.
- `frame` is the frame of that scene on which the sound starts. It defaults to 0.
- `gainDb` changes the level. It defaults to 0. Cues are summed without a limiter, so lower them if the mix clips. FFmpeg plays a mono file 3 dB quieter in each of the two channels.

A sound can play on into later scenes, and it is cut at the end of the film. Compile the manifest again after editing cues, because `film:mix` reads them from `timeline.json`:

```bash
npm run film:mix -- build/preview/timeline.json build/final/film.silent.mp4 path/to/audio build/final/film.mp4
```

The picture is copied without re-encoding, and the result is checked for one 48 kHz stereo track as long as the film. Without cues, the silent film is copied to the output.

## Independent repository transition

The existing MIT-licensed upstream copyright notice in LICENSE must remain with reused code. Once the pipeline is validated, create a new independent GitHub repository (not a fork), push a clean project history with attribution, and only delete the old fork after checking files and tags.
