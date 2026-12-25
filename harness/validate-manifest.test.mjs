import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ASPECTS, SCRIPTS } from "./compile.js";
import { compileFilm } from "./film.js";
import { MANIFEST_SCHEMA, validateManifest } from "./validate-manifest.js";

const scene = { seconds: 8, logline: "Ren waits." };
const base = { title: "Moonlight Promise", characters: [{ id: "ren" }], scenes: [scene] };
const rejects = (manifest, message) => {
  assert.throws(() => validateManifest(manifest), { message });
  assert.throws(() => compileFilm(manifest), { message });
};

test("the example manifest is valid", async () => {
  const example = JSON.parse(await readFile(new URL("../examples/moonlight-promise.json", import.meta.url), "utf8"));
  assert.equal(example.version, 1);
  validateManifest(example);
});

test("version is optional and only version 1 is accepted", () => {
  validateManifest(base);
  validateManifest({ ...base, version: 1 });
  for (const version of [0, 2, "1", null])
    rejects({ ...base, version }, "Unsupported manifest version: expected 1");
});

test("unknown film fields are named, even when the typo hides a required field", () => {
  const { scenes, ...rest } = base;
  const allowed = "(allowed: $schema, version, title, aspect, script, characters, scenes)";
  rejects({ ...rest, scene: scenes }, `Film manifest: unknown field "scene" ${allowed}`);
  rejects({ ...base, sript: "noon" }, `Film manifest: unknown field "sript" ${allowed}`);
  rejects(JSON.parse('{"title":"A","scenes":[],"__proto__":{}}'), `Film manifest: unknown field "__proto__" ${allowed}`);
});

test("unknown scene fields are named with their scene number", () => {
  rejects({ ...base, scenes: [scene, { ...scene, dialog: "Wait." }] },
    'Scene 2: unknown field "dialog" (allowed: seconds, logline, dialogue, script, characters, audio)');
});

test("character fields are checked and extra ones are kept", () => {
  for (const field of ["name", "appearance", "costume"])
    rejects({ ...base, characters: [{ id: "ren", [field]: 7 }] }, `Character 1: ${field} must be a string`);
  const characters = [{ id: "ren", props: ["sealed letter"] }];
  assert.deepEqual(compileFilm({ ...base, characters }).characters, characters);
});

test("malformed values get readable errors", () => {
  for (const manifest of [null, undefined, [], "film"]) rejects(manifest, "Film manifest required");
  rejects({ ...base, title: "  " }, "Film title required");
  rejects({ ...base, scenes: [] }, "At least one scene required");
  rejects({ ...base, scenes: [null] }, "Scene 1: must be an object");
  rejects({ ...base, characters: [null] }, "Character 1: must be an object");
  rejects({ ...base, characters: {} }, "Characters must be an array");
  rejects({ ...base, characters: [{ id: "Ren" }] }, "Character 1: Character IDs must be unique, lowercase and nonempty");
  rejects({ ...base, scenes: [{ logline: "Ren waits." }] }, "Scene 1: duration must be 8, 12 or 20 seconds");
  rejects({ ...base, scenes: [{ ...scene, characters: "ren" }] }, "Scene 1: characters must be an array");
  rejects({ ...base, scenes: [{ ...scene, script: "dusk" }] }, "Scene 1: script must be one of indigo, eclipse, noon, festival");
});

test("schema options match the compiler", () => {
  const { aspect, script, scenes } = MANIFEST_SCHEMA.properties;
  assert.deepEqual(aspect.enum, Object.keys(ASPECTS));
  assert.deepEqual(script.enum, Object.keys(SCRIPTS));
  assert.deepEqual(scenes.items.properties.script.enum, [...Object.keys(SCRIPTS), null]);
  for (const seconds of scenes.items.properties.seconds.enum)
    assert.equal(compileFilm({ ...base, scenes: [{ ...scene, seconds }] }).totalSeconds, seconds);
});
