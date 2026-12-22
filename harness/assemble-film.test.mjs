import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRate, validateProbe, validateTimeline, assembleFilm, appendStderrTail } from "./assemble-film.mjs";

assert.equal(parseRate("24000/1000"), 24);
assert.equal(parseRate("24/1"), 24);
assert.throws(() => parseRate("24/0"), /denominator in "24\/0"/);
assert.throws(() => parseRate("bad"), /Invalid frame rate "bad"/);

// Stderr capture keeps a long chunk's start and bounds only the accumulated tail.
{
  const line = `ERROR: real failure\n${"x".repeat(1200)}`;
  assert.equal(appendStderrTail("", line), line);
  const chunks = Array.from({ length: 6 }, (_, i) => `chunk-${i}: ${"y".repeat(1000)}\n`);
  let captured = "";
  for (const chunk of chunks) captured = appendStderrTail(captured, chunk);
  const combined = chunks.join("");
  assert.equal(captured.length, 4000);
  assert.equal(captured, combined.slice(-4000));
  assert.ok(captured.includes("chunk-3:"));
  assert.equal(captured.includes("chunk-1:"), false);
  assert.ok(captured.endsWith(`chunk-5: ${"y".repeat(1000)}\n`));
}

const film = { fps: 24, width: 1920, height: 1080, totalFrames: 480,
  shots: [{ id: "scene-001", startFrame: 0, endFrame: 480, frames: 480 }] };
assert.equal(validateTimeline(film), true);
assert.throws(() => validateTimeline({ ...film, totalFrames: 481 }), /mismatch/);
assert.throws(() => validateTimeline({ ...film, shots: [{ ...film.shots[0], startFrame: 1 }] }), /Noncontiguous/);
const twoShots = [{ id: "scene-001", startFrame: 0, endFrame: 480, frames: 480 },
  { id: "scene-001", startFrame: 480, endFrame: 960, frames: 480 }];
assert.throws(() => validateTimeline({ ...film, totalFrames: 960, shots: twoShots }), /Duplicate shot id: scene-001/);
assert.throws(() => validateTimeline({ ...film, shots: [null] }), /Invalid timeline/);
for (const dimension of ["width", "height"]) {
  assert.throws(() => validateTimeline({ ...film, [dimension]: 0 }), /Invalid timeline/);
  assert.throws(() => validateTimeline({ ...film, [dimension]: -1080 }), /Invalid timeline/);
}
const probe = { streams: [{ codec_type: "video", width: 1920, height: 1080,
  avg_frame_rate: "24/1", nb_frames: "480" }] };
assert.doesNotThrow(() => validateProbe(probe, film.shots[0], film));
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], width: 1080 }] }, film.shots[0], film),
  /^Error: scene-001: incorrect dimensions \(expected 1920x1080, got 1080x1080\)$/);
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], avg_frame_rate: "30000/1001" }] }, film.shots[0], film),
  /^Error: scene-001: incorrect FPS \(expected 24, got 30000\/1001\)$/);
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], avg_frame_rate: "0/0" }] }, film.shots[0], film),
  /^Error: scene-001: Invalid frame rate denominator in "0\/0"$/);
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], nb_frames: "479" }] }, film.shots[0], film),
  /^Error: scene-001: incorrect frame count \(expected 480, got 479\)$/);
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], nb_frames: undefined }] }, film.shots[0], film),
  /^Error: scene-001: incorrect frame count \(expected 480, got none\)$/);
// The finished film is checked with a synthetic { id: "final" } shot.
assert.throws(() => validateProbe({ streams: [{ ...probe.streams[0], height: 720 }] }, { id: "final", frames: 480 }, film),
  /^Error: final: incorrect dimensions \(expected 1920x1080, got 1920x720\)$/);
assert.throws(() => validateProbe({ streams: [...probe.streams, { codec_type: "audio" }] }, film.shots[0], film), /silent/);

// assembleFilm keeps its scratch directory out of the way: the .parts directory
// must be cleared before encoding and removed afterwards, on success and on
// failure, unless HTML_ANIME_KEEP_PARTS=1 asks to keep it for debugging.
const twoShotFilm = { fps: 24, width: 1920, height: 1080, totalFrames: 48,
  shots: [
    { id: "scene-001", startFrame: 0, endFrame: 24, frames: 24 },
    { id: "scene-002", startFrame: 24, endFrame: 48, frames: 24 },
  ] };

// Stands in for ffmpeg/ffprobe so the test needs no FFmpeg install.
const h264Defaults = { codec_name: "h264", profile: "High", level: 40, pix_fmt: "yuv420p",
  time_base: "1/24000", extradata: "0164002aff", extradata_size: 5 };

// probeOverrides[i] changes the reported stream fields of shot i (the final probe is never overridden).
function fakeToolchain(target, { failOnConcat = false, probeOverrides = [] } = {}) {
  let probes = 0;
  return async (binary, args) => {
    if (binary === "ffprobe") {
      const index = probes;
      const frames = index < target.shots.length ? target.shots[index].frames : target.totalFrames;
      const extra = index < target.shots.length ? (probeOverrides[index] ?? {}) : {};
      probes++;
      return JSON.stringify({ streams: [{ codec_type: "video", width: target.width,
        height: target.height, avg_frame_rate: "24/1", nb_frames: String(frames), ...h264Defaults, ...extra }] });
    }
    if (failOnConcat && (args.includes("-filter_complex") || args.includes("concat"))) throw new Error("ffmpeg exited 1: concat failed");
    await writeFile(args[args.length - 1], "");
    return "";
  };
}

async function partsFixture() {
  const root = await mkdtemp(join(tmpdir(), "html-anime-parts-"));
  const shotsDirectory = join(root, "rendered");
  await mkdir(shotsDirectory, { recursive: true });
  for (const shot of twoShotFilm.shots) await writeFile(join(shotsDirectory, `${shot.id}.mp4`), "");
  const timelinePath = join(root, "timeline.json");
  await writeFile(timelinePath, JSON.stringify(twoShotFilm));
  return { root, shotsDirectory, timelinePath, output: join(root, "final", "film.mp4") };
}

const success = await partsFixture();
try {
  const out = await assembleFilm(success.timelinePath, success.shotsDirectory, success.output,
    { runCommand: fakeToolchain(twoShotFilm) });
  assert.equal(out, success.output);
  assert.ok(existsSync(out), "the assembled film is written");
  assert.equal(existsSync(out + ".parts"), false, "a successful assembly leaves no .parts directory");
} finally {
  await rm(success.root, { recursive: true, force: true });
}

// Shots that already share codec, pix_fmt and time_base are joined with the
// concat demuxer and stream copy: no shot or final frame is re-encoded.
const copyFixture = await partsFixture();
try {
  const calls = [];
  const toolchain = fakeToolchain(twoShotFilm);
  await assembleFilm(copyFixture.timelinePath, copyFixture.shotsDirectory, copyFixture.output,
    { runCommand: async (binary, args) => { calls.push([binary, args]); return toolchain(binary, args); } });
  const encodes = calls.filter(([binary, args]) => binary === "ffmpeg" && args.includes("libx264")).length;
  assert.equal(encodes, 0, `matching shots are stream-copied, not re-encoded (libx264 runs: ${encodes})`);
  const join = calls.find(([binary, args]) => binary === "ffmpeg" && args.includes("concat"));
  assert.ok(join, "a concat demuxer join is run");
  assert.ok(join[1].includes("copy"), "the concat join uses -c copy");
} finally {
  await rm(copyFixture.root, { recursive: true, force: true });
}

// Shots whose parameter sets differ, or that are not already H.264 yuv420p,
// must take the re-encoding fallback, never the stream copy.
for (const [label, override] of [
  ["profile", { profile: "Main" }],
  ["level", { level: 41 }],
  ["extradata", { extradata: "0164002bff", extradata_size: 5 }],
  ["time_base", { time_base: "1/12288" }],
  ["pix_fmt", { pix_fmt: "yuv444p" }],
  ["codec", { codec_name: "hevc" }],
]) {
  const mismatch = await partsFixture();
  try {
    const calls = [];
    const toolchain = fakeToolchain(twoShotFilm, { probeOverrides: [{}, override] });
    await assembleFilm(mismatch.timelinePath, mismatch.shotsDirectory, mismatch.output,
      { runCommand: async (binary, args) => { calls.push([binary, args]); return toolchain(binary, args); } });
    const copies = calls.filter(([binary, args]) => binary === "ffmpeg" && args.includes("copy")).length;
    const encodes = calls.filter(([binary, args]) => binary === "ffmpeg" && args.includes("libx264")).length;
    assert.equal(copies, 0, `a differing ${label} is not stream-copied`);
    assert.equal(encodes, 3, `a differing ${label} takes the re-encoding fallback (libx264 runs: ${encodes})`);
  } finally {
    await rm(mismatch.root, { recursive: true, force: true });
  }
}

const failure = await partsFixture();
try {
  await assert.rejects(
    assembleFilm(failure.timelinePath, failure.shotsDirectory, failure.output,
      { runCommand: fakeToolchain(twoShotFilm, { failOnConcat: true }) }),
    /concat failed/);
  assert.equal(existsSync(failure.output + ".parts"), false, "a failed assembly leaves no .parts directory");
} finally {
  await rm(failure.root, { recursive: true, force: true });
}

const kept = await partsFixture();
try {
  const staleDir = kept.output + ".parts";
  await mkdir(staleDir, { recursive: true });
  await writeFile(join(staleDir, "part-999.mp4"), "left over from a crashed run");
  process.env.HTML_ANIME_KEEP_PARTS = "1";
  await assembleFilm(kept.timelinePath, kept.shotsDirectory, kept.output,
    { runCommand: fakeToolchain(twoShotFilm) });
  delete process.env.HTML_ANIME_KEEP_PARTS;
  assert.deepEqual((await readdir(staleDir)).sort(), ["concat.txt"],
    "stale parts are cleared before encoding and kept when HTML_ANIME_KEEP_PARTS=1");
} finally {
  delete process.env.HTML_ANIME_KEEP_PARTS;
  await rm(kept.root, { recursive: true, force: true });
}

console.log("Film assembler validation tests passed");
