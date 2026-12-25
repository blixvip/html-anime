---
name: html-anime-continuity
description: Keep a multi-scene html-anime film consistent — the manifest, per-scene frame ranges, one composition per scene, and characters that do not change between scenes. Use when a sheet opens with a "Continuity contract" or a film manifest has more than one scene.
---

# Continuity

A film is several sheets that share one cast. Each scene is drawn alone and joined later, so nothing carries over unless you carry it.

Read this only when the sheet opens with a `# Continuity contract`. A single short does not need it. Inside a scene, the other five skills still own their subjects.

## What you are given

- The manifest: title, `aspect`, `script`, the `characters` registry, and `scenes` in playback order. `examples/moonlight-promise.json` is one.
- One `scene-NNN.md` per scene. Its `# Continuity contract` header names the film, the scene, the frame range, and the characters in that scene.
- `timeline.json`: every scene's `startFrame`, `endFrame`, `frames`, and `seconds`.

These files are the contract. If one is wrong, change the manifest and compile again. Do not edit a sheet or the timeline by hand.

## Order of work

Run from the repository root:

```
node harness/film-cli.mjs <manifest.json> build/film
node harness/preview-film.mjs <manifest.json> build/preview
```

The first writes the sheets. The second writes `build/preview/timeline.json` and a placeholder `index.html` for each scene. Replace each placeholder with your drawing.

Preview generation overwrites every `build/preview/scene-NNN/index.html`. Once you have drawn a scene, do not run `film:preview` or `film:full` again without copying your scenes out first. Both also use the example manifest, not yours.

Read every sheet before you draw the first scene. Draw the scenes in order.

## Frame ranges

- `[480, 960)` starts on film frame 480 and stops before 960. The next scene starts on 960. Ranges do not overlap or leave a gap.
- The range is the scene's place in the film. It is not the scene's clock. Every scene's own timeline starts at 0 and runs for `seconds`.
- Film frame `f` is scene time `(f - startFrame) / 24`.
- Do not add a pause, a title, or an overlap between scenes. It would break the frame count.

## One composition per scene

Write each scene to the path on its Build line, `build/preview/scene-NNN/index.html`. That path replaces the `films/<slug>/index.html` named in the other skills, because the renderer reads nothing else.

- One file holds one whole scene, with every shot on its sheet and one sakuga shot.
- A scene cannot read another scene's DOM, variables, or timeline. Copy shared drawings and CSS into each file.
- Keep fonts and other assets in the scene's directory, or use a relative path that resolves from it.

## Characters do not change

Before the first scene, draw one model of each character from `appearance` and `costume`. Copy that SVG into every scene the character is in. Change the pose, the crop, and the expression. Do not change:

- hair shape, face proportions, and distinguishing marks
- costume pieces, trim, and which side a prop or a scar is on
- the paint name each part uses, such as `hair` for hair and `accent` for the trim

The paint name is fixed, and the hex comes from the scene's sheet. A scene may set its own `script`, so the same `accent` trim can have a different hex there. Never bring a hex from another scene's sheet.

If the registry names a color the sheet does not have, choose the nearest paint name once and use it in every scene. If the registry leaves something out, decide it in the first scene and keep it.

Draw only the characters listed in the contract header. If the logline names someone who is not listed, ask, or add them to the manifest and compile again.

## Between scenes

- The button shot fades to `ink`, so every scene ends on `ink`. The next scene opens on its own establish shot.
- A place that returns keeps its skyline, its light source, and its layout. Weather and time of day change only when a logline says so.
- What a character holds, wears, or has lost at the end of a scene is still true at the start of the next.
- Keep the direction of travel. A character running left to right does not turn around at the join.

## What the renderer checks

Each scene is refused unless its root element matches the timeline:

- `data-composition-id` is present. Use `film`, and register the paused timeline as `window.__timelines["film"]`.
- `data-duration` is that scene's `seconds`, not the film's `totalSeconds`.
- `data-width` and `data-height` are the film's `width` and `height`. Every scene has the same size.

`skills/html-anime-render/SKILL.md` owns the rest of the file, including the determinism rules. Scenes render silent, so do not add audio to the scene HTML. List sounds in the manifest's `audio` cues, which `npm run film:mix` adds after assembly.

## Done

`npx hyperframes lint` and `npx hyperframes validate` pass in every scene directory. Then:

```
npm run film:render
npm run film:assemble -- build/preview/timeline.json build/rendered build/final/<name>.mp4
```

Watch the finished film across each join. Done when every character is recognizably the same person, in the same clothes, in every scene.
