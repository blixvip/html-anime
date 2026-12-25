import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PINNED_GSAP, lintScene, lintScenes } from "./lint-scene.mjs";
import { buildPreview } from "./preview-film.mjs";

const scene = code => `<!doctype html>
<script src="${PINNED_GSAP}"></script>
<div data-composition-id="film"></div>
<script>
const tl = gsap.timeline({ paused: true });
${code}
window.__timelines = { film: tl };
</script>`;
const rules = html => lintScene(html).map(({ rule }) => rule);

for (const [rule, code] of [
  ["no-async", "async function build() {}"],
  ["no-async", "await document.fonts.ready;"],
  ["no-async", "Promise.resolve().then(build);"],
  ["no-async", "setTimeout(build, 100);"],
  ["no-async", "window.setInterval(build, 100);"],
  ["no-async", "requestAnimationFrame(build);"],
  ["no-async", 'import("./rain.js");'],
  ["no-random", "const x = Math.random() * 100;"],
  ["no-random", "const pick = Math.random;"],
  ["no-random", "const label = `drop ${Math.random()}`;"],
  ["no-clock", "const t = Date.now();"],
  ["no-clock", "const t = performance.now();"],
  ["no-clock", "const t = new Date();"],
  ["no-clock", "const t = +new Date;"],
  ["no-infinite-repeat", 'tl.to("#rain", { y: 90, repeat: -1 }, 0);'],
  ["no-animated-visibility", 'tl.set("#a", { visibility: "hidden" }, 1);'],
  ["no-animated-visibility", 'tl.fromTo("#a", { display: "none" }, { opacity: 1 }, 1);'],
  ["no-animated-visibility", 'tl.to("#a", { "display": "block" }, 1);']
]) {
  test(`${rule} reports ${code}`, () => assert.deepEqual(rules(scene(code)), [rule]));
}

for (const code of [
  "// No Math.random() or Date.now() here.",
  "/* setTimeout(build, 100) would break\n   the renderer */",
  'const line = "await the Promise, async";',
  "const line = 'it\\'s Math.random()';",
  "const line = `Date.now() ${name} setTimeout(x)`;",
  "const slug = title.replace(/Math.random()/g, '');",
  "const half = w / 2; const third = h / 3;",
  "const premiere = new Date(2026, 11, 24);",
  'tl.to("#rain", { y: 90, repeat: 15 }, 0);',
  'tl.to("#a", { attr: { "data-note": "display: none" } }, 0);',
  'document.querySelector("#a").style.display = "block";',
  "const layout = { display: 2 };",
  "const options = { async: false };"
]) {
  test(`allows ${JSON.stringify(code)}`, () => assert.deepEqual(rules(scene(code)), []));
}

test("reports the rule, the line and the offending code", () => {
  assert.deepEqual(lintScene(scene("\nconst x = Math.random();")), [
    { rule: "no-random", line: 7, text: "const x = Math.random();" }
  ]);
});

test("keeps scanning after code nested in a template literal", () => {
  const code = "const a = `x ${[1].map(n => { return `${n}`; })} y`;\nconst b = Math.random();";
  assert.deepEqual(lintScene(scene(code)), [{ rule: "no-random", line: 7, text: "const b = Math.random();" }]);
});

test("allows only the pinned GSAP as a remote script", () => {
  const script = src => `<script src="${src}"></script>`;
  assert.deepEqual(rules(script(PINNED_GSAP)), []);
  assert.deepEqual(rules(script("./helpers.js")), []);
  for (const src of [
    PINNED_GSAP.replace(/@[^/]+/, "@3.0.0"),
    "https://example.com/gsap.min.js",
    "http://example.com/x.js",
    "//example.com/x.js"
  ]) assert.deepEqual(rules(script(src)), ["no-remote-script"], src);
  assert.deepEqual(rules("<script async src=https://example.com/x.js></script>"), ["no-remote-script"]);
});

test("ignores commented-out scripts and data blocks", () => {
  assert.deepEqual(rules("<!-- <script>Math.random()</script> -->"), []);
  assert.deepEqual(rules('<script type="application/json">{"note":"Math.random()"}</script>'), []);
});

test("the scene in films/ passes", async () => {
  const roof = await readFile(new URL("../films/roof/index.html", import.meta.url), "utf8");
  assert.deepEqual(lintScene(roof), []);
});

test("lintScenes accepts generated previews and lists every problem in a bad one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "lint-scene-"));
  try {
    const manifest = new URL("../examples/moonlight-promise.json", import.meta.url);
    await writeFile(join(dir, "film.json"), await readFile(manifest));
    await buildPreview(join(dir, "film.json"), join(dir, "preview"));
    const { shots } = JSON.parse(await readFile(join(dir, "preview", "timeline.json"), "utf8"));
    await lintScenes(shots, join(dir, "preview"));

    await mkdir(join(dir, "preview", "bad"));
    await writeFile(join(dir, "preview", "bad", "index.html"), scene("Date.now();\nMath.random();"));
    await assert.rejects(lintScenes([...shots, { id: "bad" }], join(dir, "preview")), error => {
      assert.match(error.message, /bad\/index\.html:6 no-clock: Date\.now\(\);\nbad\/index\.html:7 no-random: Math\.random\(\);$/);
      return true;
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
