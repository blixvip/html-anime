import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPreview } from "./preview-film.mjs";

const dir = await mkdtemp(join(tmpdir(), "html-anime-preview-"));
try {
  const manifest = fileURLToPath(new URL("../examples/moonlight-promise.json", import.meta.url));
  const result = await buildPreview(manifest, dir);
  assert.equal(result.scenes, 3);
  assert.equal(result.frames, 1440);
  const timeline = JSON.parse(await readFile(join(dir, "timeline.json"), "utf8"));
  assert.equal(timeline.totalFrames, 1440);
  for (let i = 1; i <= 3; i++) {
    const html = await readFile(join(dir, `scene-${String(i).padStart(3, "0")}`, "index.html"), "utf8");
    const gsapScript = html.match(
      /<script src="(https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@[^"]+\/dist\/gsap\.min\.js)"><\/script>/
    );
    assert.ok(gsapScript, "Preview should include the GSAP CDN script");
    assert.match(
      gsapScript[1],
      /^https:\/\/cdn\.jsdelivr\.net\/npm\/gsap@[^/]+\/dist\/gsap\.min\.js$/,
      "GSAP URL should match the renderer's wildcard route"
    );
    assert.match(html, /data-composition-id="film"/);
    assert.match(html, /data-duration="20"/);
    assert.match(html, /window.__timelines\["film"\]/);
    assert.match(html, /<svg /);
  }

  async function previewHtml(manifest, label) {
    const manifestPath = join(dir, `${label}.json`);
    const outputDir = join(dir, label);
    await writeFile(manifestPath, JSON.stringify(manifest));
    await buildPreview(manifestPath, outputDir);
    return readFile(join(outputDir, "scene-001", "index.html"), "utf8");
  }

  function dialogueSvg(html) {
    const text = html.match(/<text x="([^"]+)" y="([^"]+)"[^>]*font-size="([^"]+)"[^>]*>(.*?)<\/text>/s);
    assert.ok(text, "Preview should include the dialogue text element");
    const [, x, y, fontSize, content] = text;
    const spans = [...content.matchAll(/<tspan x="([^"]+)" dy="([^"]+)">(.*?)<\/tspan>/gs)].map(match => ({
      x: Number(match[1]), dy: Number(match[2]), text: match[3]
    }));
    assert.ok(spans.length > 0, "Dialogue should be split into positioned tspans");
    return { x: Number(x), y: Number(y), fontSize: Number(fontSize), spans };
  }

  const longDialogue = Array.from({ length: 60 }, (_, index) => `w${index % 10}`).join(" ");
  assert.equal(longDialogue.length, 179);
  for (const [label, aspect, width, height] of [
    ["wrap-wide", "16:9", 1920, 1080],
    ["wrap-tall", "9:16", 1080, 1920],
  ]) {
    const html = await previewHtml({
      title: `Long dialogue ${aspect}`,
      aspect,
      script: "indigo",
      characters: [],
      scenes: [{ seconds: 8, logline: "A quiet rooftop.", characters: [], dialogue: longDialogue }]
    }, label);
    const dialogue = dialogueSvg(html);
    assert.equal(dialogue.x, width / 2);
    assert.ok(dialogue.spans.length > 1, `${aspect}: a 179-character line should wrap`);
    assert.ok(dialogue.spans.length <= 3, `${aspect}: dialogue should stay within three lines`);
    assert.equal(dialogue.spans.map(span => span.text).join(" "), longDialogue);
    for (const span of dialogue.spans) {
      assert.equal(span.x, width / 2);
      assert.ok(span.text.length <= Math.floor((width * 0.9) / (dialogue.fontSize * 0.5)),
        `${aspect}: each line should fit the estimated frame width`);
    }
    const baselines = [dialogue.y];
    for (let i = 1; i < dialogue.spans.length; i++) {
      baselines.push(baselines[i - 1] + dialogue.spans[i].dy);
    }
    assert.ok(Math.min(...baselines) - dialogue.fontSize * 0.8 >= Math.round(height * 0.91),
      `${aspect}: wrapped text should start inside the bottom band`);
    assert.ok(Math.max(...baselines) + dialogue.fontSize * 0.2 <= height,
      `${aspect}: wrapped text should stay inside the frame`);
  }

  const unbroken = "a".repeat(180);
  const unbrokenHtml = await previewHtml({
    title: "Unbroken dialogue",
    aspect: "9:16",
    script: "indigo",
    characters: [],
    scenes: [{ seconds: 8, logline: "A quiet rooftop.", characters: [], dialogue: unbroken }]
  }, "wrap-unbroken");
  const unbrokenDialogue = dialogueSvg(unbrokenHtml);
  assert.ok(unbrokenDialogue.spans.length > 1);
  assert.ok(unbrokenDialogue.spans.length <= 3);
  assert.equal(unbrokenDialogue.spans.map(span => span.text).join(""), unbroken);

  const escapedHtml = await previewHtml({
    title: "Escaped dialogue",
    aspect: "16:9",
    script: "indigo",
    characters: [],
    scenes: [{ seconds: 8, logline: "A quiet rooftop.", characters: [], dialogue: `A & B < C > D "E" 'F'` }]
  }, "wrap-escaped");
  const escapedDialogue = dialogueSvg(escapedHtml);
  assert.equal(escapedDialogue.spans.length, 1);
  assert.equal(escapedDialogue.spans[0].text, "A &amp; B &lt; C &gt; D &quot;E&quot; &#39;F&#39;");
  assert.doesNotMatch(escapedHtml, /< C/);

  console.log("Film preview generation tests passed");
} finally {
  await rm(dir, { recursive: true, force: true });
}
