import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { compileBrief } from "./compile.js";
import { compileFilm } from "./film.js";

const CONTINUITY = "skills/html-anime-continuity/SKILL.md";
const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const readingOrder = sheet => sheet.match(/^Read, in order: (.+)\.$/m)[1].split(", ");
const scene = { seconds: 8, logline: "Ren waits." };
const film = scenes => compileFilm({ title: "Moonlight Promise", scenes });

test("film sheets read the continuity skill first, and single shorts do not", () => {
  const single = readingOrder(compileBrief({ ...scene, aspect: "16:9", script: "indigo" }).markdown);
  assert.equal(single.length, 5);
  assert.ok(!single.includes(CONTINUITY));
  for (const shot of [...film([scene]).shots, ...film([scene, scene]).shots])
    assert.deepEqual(readingOrder(shot.sheet), [CONTINUITY, ...single]);
});

test("every skill is named after its directory and listed for readers", async () => {
  const [site, readme] = [await read("index.html"), await read("README.md")];
  for (const name of await readdir(new URL("../skills/", import.meta.url))) {
    const path = `skills/${name}/SKILL.md`;
    assert.match(await read(path), new RegExp(`^---\\r?\\nname: ${name}\\r?\\ndescription: \\S`), path);
    assert.ok(site.includes(`href="${path}"`), `index.html links ${path}`);
    assert.ok(readme.includes(path), `README.md lists ${path}`);
  }
});
