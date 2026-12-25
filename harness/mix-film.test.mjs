import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileFilm } from "./film.js";
import { mixArgs, mixFilm, resolveCues, validateMixedProbe } from "./mix-film.mjs";

const manifest = {
  title: "Moonlight Promise",
  scenes: [
    { seconds: 8, logline: "Ren waits.", audio: [{ file: "rain.wav", gainDb: -12 }] },
    { seconds: 12, logline: "Ren runs.", audio: [{ file: "voice/ren.wav", frame: 37 }] }
  ]
};
const film = compileFilm(manifest);
const video = { codec_type: "video", width: 1920, height: 1080, avg_frame_rate: "24/1", nb_frames: "480" };
const audio = { codec_type: "audio", sample_rate: "48000", channels: 2, channel_layout: "stereo", duration: "20.000000" };

test("cues are placed with the timeline's frame cursor", () => {
  assert.deepEqual(film.audio, [
    { file: "rain.wav", shotId: "scene-001", startFrame: 0, gainDb: -12 },
    { file: "voice/ren.wav", shotId: "scene-002", startFrame: 192 + 37, gainDb: 0 }
  ]);
  assert.deepEqual(compileFilm({ title: "A", scenes: [{ seconds: 8, logline: "Ren waits." }] }).audio, []);
});

test("manifest cues are checked", () => {
  const withCue = cue => () => compileFilm({ title: "A", scenes: [{ seconds: 8, logline: "Ren waits.", audio: [cue] }] });
  assert.throws(withCue({}), { message: "Scene 1: audio[0].file is required" });
  assert.throws(withCue({ file: "a.wav", at: 2 }), { message: 'Scene 1: unknown field "at" (allowed: file, frame, gainDb)' });
  for (const frame of [-1, 1.5, 192])
    assert.throws(withCue({ file: "a.wav", frame }), { message: "Scene 1: audio[0].frame must be a whole frame from 0 to 191" });
  assert.equal(withCue({ file: "a.wav", frame: 191 })().audio[0].startFrame, 191);
});

test("frames become exact sample offsets", () => {
  assert.deepEqual(resolveCues(film, "sound").map(c => [c.source, c.startSample]),
    [[resolve("sound", "rain.wav"), 0], [resolve("sound", "voice/ren.wav"), 229 * 2000]]);
  assert.deepEqual(resolveCues({ ...film, audio: undefined }, "sound"), []);
});

test("hand-edited timeline cues are checked", () => {
  const cue = film.audio[0];
  const withCue = change => () => resolveCues({ ...film, audio: [{ ...cue, ...change }] }, "sound");
  for (const file of ["../secret.wav", "voice/../../secret.wav", resolve("elsewhere.wav"), "."])
    assert.throws(withCue({ file }), /outside the audio directory/);
  assert.doesNotThrow(withCue({ file: "..rain.wav" }));
  for (const startFrame of [-1, 1.5, 480, "0"]) assert.throws(withCue({ startFrame }), /whole frame from 0 to 479/);
  assert.throws(withCue({ gainDb: "0dB,anullsink" }), /gainDb must be a number/);
  assert.throws(withCue({ file: "" }), /Audio cue 1: file required/);
  assert.throws(() => resolveCues({ ...film, audio: {} }, "sound"), /must be an array/);
});

test("the mix copies the picture and fits the film length", () => {
  const args = mixArgs(film, resolveCues(film, "sound"), "in.mp4", "out.mp4");
  const filter = args[args.indexOf("-filter_complex") + 1];
  assert.equal(args[args.indexOf("-c:v") + 1], "copy");
  assert.match(filter, /\[1:a:0\].*volume=-12dB,adelay=0S\|0S,apad=whole_len=960000,atrim=end_sample=960000\[cue0\]/);
  assert.match(filter, /\[2:a:0\].*volume=0dB,adelay=458000S\|458000S,apad=whole_len=960000,atrim=end_sample=960000\[cue1\]/);
  assert.match(filter, /amix=inputs=2:duration=longest,volume=2\[mix\]$/);
});

test("the mixed film is probed for picture, layout and duration", () => {
  const check = (...streams) => () => validateMixedProbe({ streams }, film);
  assert.doesNotThrow(check(video, audio));
  assert.throws(check(video), /expected 1 audio stream, got 0/);
  assert.throws(check(video, audio, audio), /expected 1 audio stream, got 2/);
  assert.throws(check({ ...video, nb_frames: "479" }, audio), /incorrect frame count/);
  assert.throws(check(video, { ...audio, sample_rate: "44100" }), /incorrect sample rate/);
  assert.throws(check(video, { ...audio, channels: 1, channel_layout: "mono" }), /expected stereo, got mono/);
  for (const duration of ["19.9", "20.1", undefined])
    assert.throws(check(video, { ...audio, duration }), /incorrect audio duration/);
});

async function fixture(t, timeline = film) {
  const root = await mkdtemp(join(tmpdir(), "html-anime-mix-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { timeline: join(root, "timeline.json"), film: join(root, "silent.mp4"),
    audio: join(root, "sound"), output: join(root, "final", "film.mp4") };
  await mkdir(join(paths.audio, "voice"), { recursive: true });
  await writeFile(paths.timeline, JSON.stringify(timeline));
  await writeFile(paths.film, "silent picture");
  for (const cue of film.audio) await writeFile(join(paths.audio, cue.file), "");
  return paths;
}

// Stands in for ffmpeg/ffprobe so the test needs no FFmpeg install.
const toolchain = (mixedAudio = audio) => async (binary, args) => {
  const path = args.at(-1);
  if (binary === "ffmpeg") { await writeFile(path, "mixed"); return ""; }
  const streams = path.endsWith(".wav") ? [audio] : path.endsWith(".partial.mp4") ? [video, mixedAudio] : [video];
  return JSON.stringify({ streams });
};
const mix = (p, runCommand, output = p.output) => mixFilm(p.timeline, p.film, p.audio, output, { runCommand });

test("a checked mix replaces the output", async t => {
  const p = await fixture(t);
  assert.deepEqual(await mix(p, toolchain()), { path: p.output, cues: 2 });
  assert.equal(await readFile(p.output, "utf8"), "mixed");
  assert.equal(existsSync(`${p.output}.partial.mp4`), false);
});

test("a rejected mix leaves the earlier output alone", async t => {
  const p = await fixture(t);
  await mkdir(join(p.output, ".."));
  await writeFile(p.output, "earlier film");
  await assert.rejects(mix(p, toolchain({ ...audio, duration: "3" })), /incorrect audio duration/);
  assert.equal(await readFile(p.output, "utf8"), "earlier film");
  assert.equal(existsSync(`${p.output}.partial.mp4`), false);
});

test("without cues the silent film is copied", async t => {
  const p = await fixture(t, { ...film, audio: [] });
  assert.deepEqual(await mix(p, toolchain()), { path: p.output, cues: 0 });
  assert.equal(await readFile(p.output, "utf8"), "silent picture");
});

test("bad inputs fail before FFmpeg runs", async t => {
  const p = await fixture(t);
  const noEncode = streams => async binary => {
    assert.equal(binary, "ffprobe");
    return JSON.stringify({ streams });
  };
  await assert.rejects(mix(p, noEncode([video]), p.film), /different file/);
  await assert.rejects(mix(p, noEncode([video, audio])), /must be silent/);
  await assert.rejects(mix(p, noEncode([video])), /rain\.wav: no audio stream/);
  await rm(join(p.audio, "rain.wav"));
  await assert.rejects(mix(p, noEncode([video])), /Audio file not found/);
});
