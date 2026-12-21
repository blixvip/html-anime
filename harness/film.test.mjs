import assert from "node:assert/strict";
import { compileFilm } from "./film.js";

const base = {
  title: "Moonlight Promise",
  aspect: "16:9",
  script: "indigo",
  characters: [{ id: "ren", name: "Ren" }],
  scenes: [
    { seconds: 20, logline: "Ren stands under a moon in the rain.", characters: ["ren"] },
    { seconds: 20, logline: "Ren runs across the rooftop as lightning flashes.", characters: ["ren"] },
    { seconds: 20, logline: "Ren reaches the edge and sees the city below.", characters: ["ren"] }
  ]
};
const film = compileFilm(base);
assert.equal(film.totalSeconds, 60);
assert.equal(film.totalFrames, 1440);
assert.equal(film.shots.length, 3);
assert.deepEqual(film.shots.map(s => [s.startFrame, s.endFrame]), [[0, 480], [480, 960], [960, 1440]]);
assert.ok(film.shots.every(s => s.sheet.includes("# html-anime")));
// blixvip/html-anime#26: render-film.mjs loads <html-scenes-dir>/<shot.id>/index.html,
// so each film sheet must send the agent to its own scene-NNN/index.html. The single-film
// films/<slug>/index.html is invisible to the renderer, and collides when two scenes
// share their first four content words.
for (const shot of film.shots) {
  const target = shot.sheet.match(/^Write (.+)$/m)?.[1];
  assert.ok(target, `${shot.id}: sheet should say where to write the scene`);
  assert.match(
    target,
    new RegExp(`(^|/)${shot.id}/index\\.html\\.?$`),
    `${shot.id}: sheet should name its own ${shot.id}/index.html, got "${target}"`,
  );
}
// Additive: the destination is exactly <FILM_DIR>/<shot.id>/index.html with its trailing period, on a
// single Build line, and ids come from the same scene-NNN source as preview-film.mjs and render-film.mjs.
assert.deepEqual(film.shots.map(s => s.id), ["scene-001", "scene-002", "scene-003"]);
for (const shot of film.shots) {
  assert.equal(shot.sheet.match(/^Write (.+)$/m)?.[1], `build/preview/${shot.id}/index.html.`);
  assert.equal([...shot.sheet.matchAll(/^Write /gm)].length, 1, `${shot.id}: one Build line`);
}
// Two scenes whose loglines share their first four content words keep separate destinations.
const colliding = compileFilm({
  ...base,
  scenes: [
    { seconds: 8, logline: "Ren stands under a moon in the rain." },
    { seconds: 8, logline: "Ren stands under a moon at dawn." },
    { seconds: 8, logline: "Ren stands under a moon at dusk." }
  ]
});
assert.equal(new Set(colliding.shots.map(s => s.slug)).size, 1);
assert.deepEqual(
  colliding.shots.map(s => s.sheet.match(/^Write (.+)$/m)?.[1]),
  ["build/preview/scene-001/index.html.", "build/preview/scene-002/index.html.", "build/preview/scene-003/index.html."],
);
assert.throws(() => compileFilm({ ...base, scenes: [{ seconds: 15, logline: "No" }] }), /duration/);
assert.throws(() => compileFilm({ ...base, scenes: [{ seconds: 20, logline: "Hello", characters: ["missing"] }] }), /unknown character/);
assert.throws(() => compileFilm({ ...base, characters: [{ id: "ren" }, { id: "ren" }] }), /unique/);
for (const bad of ["toString", "constructor", "__proto__"]) {
  assert.throws(() => compileFilm({ ...base, aspect: bad }), /Unsupported aspect ratio/);
  assert.throws(() => compileFilm({ ...base, script: bad }), /Unsupported color script/);
}
for (const bad of [{}, [], 42, true]) {
  assert.throws(
    () => compileFilm({ ...base, scenes: [{ seconds: 8, logline: bad }] }),
    /Scene 1: logline must be a string/,
  );
  assert.throws(
    () => compileFilm({ ...base, scenes: [{ seconds: 8, logline: "Ren waits.", dialogue: bad }] }),
    /Scene 1: dialogue must be a string/,
  );
}
// Missing/null loglines keep the existing readable error, and null dialogue is empty.
assert.throws(() => compileFilm({ ...base, scenes: [{ seconds: 8, logline: null }] }), /Write the scene first/);
assert.equal(
  compileFilm({ ...base, scenes: [{ seconds: 8, logline: "Ren waits.", dialogue: null }] }).totalSeconds,
  8,
);
console.log("Film compiler tests passed");
