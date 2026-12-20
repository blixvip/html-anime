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
