import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { checkComposition, validateRenderConfig, discardPartialShot, checkFfmpeg, pipeFramesToEncoder } from "./render-film.mjs";

const film = { fps: 24, width: 1920, height: 1080, totalFrames: 480,
  shots: [{ id: "scene-001", seconds: 20, startFrame: 0, endFrame: 480, frames: 480 }] };

const composition = { id: "scene-001", duration: 20, width: 1920, height: 1080, hasTimeline: true };

test("checkComposition accepts matching metadata and timeline", () => {
  assert.deepEqual(checkComposition(composition, film.shots[0], film), []);
});

test("checkComposition reports a missing composition root", () => {
  assert.deepEqual(
    checkComposition({ ...composition, id: undefined, hasTimeline: false }, film.shots[0], film),
    ["data-composition-id root missing"],
  );
});

test("checkComposition reports a missing GSAP timeline", () => {
  assert.deepEqual(
    checkComposition({ ...composition, hasTimeline: false }, film.shots[0], film),
    ['no GSAP timeline registered under "scene-001"'],
  );
});

test("checkComposition reports duration mismatches", () => {
  assert.deepEqual(
    checkComposition({ ...composition, duration: 12 }, film.shots[0], film),
    ["data-duration 12 (expected 20)"],
  );
});

test("checkComposition reports dimension mismatches", () => {
  assert.deepEqual(
    checkComposition({ ...composition, width: 1080, height: 1920 }, film.shots[0], film),
    ["data-width 1080 (expected 1920)", "data-height 1920 (expected 1080)"],
  );
});

test("validateRenderConfig accepts a valid 24 FPS timeline", () => {
  assert.equal(validateRenderConfig(film), true);
});
for (const [label, seconds] of [
  ["missing", undefined],
  ["zero", 0],
  ["negative", -1],
  ["NaN", NaN],
  ["Infinity", Infinity],
  ["mismatched", 8],
]) {
  test(`validateRenderConfig rejects ${label} shot seconds`, () => {
    const shot = { ...film.shots[0], seconds };

    if (seconds === undefined) {
      delete shot.seconds;
    }

    assert.throws(
      () => validateRenderConfig({ ...film, shots: [shot] }),
      error => {
        assert.ok(error.message.includes("scene-001"));
        assert.ok(error.message.includes(String(seconds)));
        assert.ok(error.message.includes("480"));
        return true;
      },
    );
  });
}

for (const fps of [23, 25, 30, 60]) {
  test(`validateRenderConfig rejects ${fps} FPS`, () => {
    assert.throws(() => validateRenderConfig({ ...film, fps }), /24 FPS only/);
  });
}

for (const dimension of ["width", "height"]) {
  test(`validateRenderConfig rejects ${dimension} of 0`, () => {
    assert.throws(() => validateRenderConfig({ ...film, [dimension]: 0 }), /Invalid timeline/);
  });

  test(`validateRenderConfig rejects negative ${dimension}`, () => {
    assert.throws(() => validateRenderConfig({ ...film, [dimension]: -1080 }), /Invalid timeline/);
  });

  test(`validateRenderConfig rejects ${dimension} above 3840`, () => {
    assert.throws(() => validateRenderConfig({ ...film, [dimension]: 3841 }), /Canvas exceeds renderer limit/);
  });

  test(`validateRenderConfig accepts ${dimension} exactly 3840`, () => {
    assert.equal(validateRenderConfig({ ...film, [dimension]: 3840 }), true);
  });
}

test("validateRenderConfig accepts both dimensions exactly 3840", () => {
  assert.equal(validateRenderConfig({ ...film, width: 3840, height: 3840 }), true);
});

test("validateRenderConfig delegates missing timeline validation", () => {
  assert.throws(() => validateRenderConfig(null), /Invalid timeline/);
});

test("validateRenderConfig delegates empty shots validation", () => {
  assert.throws(() => validateRenderConfig({ ...film, shots: [] }), /Invalid timeline/);
});

test("validateRenderConfig delegates shot continuity validation", () => {
  const shots = [{ ...film.shots[0], startFrame: 1 }];
  assert.throws(() => validateRenderConfig({ ...film, shots }), /Noncontiguous timeline/);
});

test("validateRenderConfig delegates total frame validation", () => {
  assert.throws(() => validateRenderConfig({ ...film, totalFrames: 481 }), /Total frame mismatch/);
});

test("discardPartialShot stops a running encoder and removes its partial output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "html-anime-partial-"));
  const destination = join(dir, "scene-001.mp4");
  await writeFile(destination, "partial mp4");
  const encoder = spawn(
    process.execPath,
    ["-e", "process.stdout.write('ready'); setInterval(() => {}, 1000)"],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  await new Promise((resolve, reject) => {
    encoder.stdout.once("data", resolve);
    encoder.once("error", reject);
  });
  const closed = new Promise(resolve => encoder.once("close", resolve));
  try {
    await discardPartialShot(encoder, destination, closed);
    assert.equal(existsSync(destination), false);
    assert.notEqual(encoder.signalCode, null);
  } finally {
    if (encoder.exitCode === null && encoder.signalCode === null) encoder.kill("SIGKILL");
    await rm(dir, { recursive: true, force: true });
  }
});

test("discardPartialShot removes output after the encoder already exited", async () => {
  const dir = await mkdtemp(join(tmpdir(), "html-anime-partial-"));
  const destination = join(dir, "scene-001.mp4");
  await writeFile(destination, "partial mp4");
  const encoder = spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: "ignore" });
  const closed = new Promise(resolve => encoder.once("close", resolve));
  await closed;
  try {
    await discardPartialShot(encoder, destination, closed);
    assert.equal(existsSync(destination), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("checkFfmpeg reports a missing binary", async () => {
  await assert.rejects(checkFfmpeg("ffmpeg-does-not-exist-html-anime-test"), /ffmpeg not found on PATH/);
});

test("checkFfmpeg reports a failed version check", async () => {
  await assert.rejects(checkFfmpeg(process.execPath), /ffmpeg check failed \(\d+\)/);
});

test("renderer CLI reports missing ffmpeg before creating output", async () => {
  const dir = await mkdtemp(join(tmpdir(), "html-anime-render-"));
  const timeline = join(dir, "timeline.json");
  const output = join(dir, "output");
  try {
    await writeFile(timeline, JSON.stringify(film));
    const child = spawn(process.execPath, ["harness/render-film.mjs", timeline, dir, output], {
      cwd: new URL("..", import.meta.url), env: { ...process.env, PATH: "" }, stdio: ["ignore", "ignore", "pipe"]
    });
    let stderr = "";
    child.stderr.on("data", chunk => { stderr += chunk; });
    const code = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    });
    assert.equal(code, 1);
    assert.equal(stderr.trim(), "ffmpeg not found on PATH");
    assert.equal(existsSync(output), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("pipeFramesToEncoder reports a missing binary", async () => {
  const encoder = spawn("ffmpeg-does-not-exist-html-anime-test", [], { stdio: ["pipe", "ignore", "pipe"] });
  await assert.rejects(pipeFramesToEncoder(encoder, 1, () => Buffer.alloc(1024)), /ffmpeg not found on PATH/);
});

test("pipeFramesToEncoder stops waiting for drain when the encoder fails", { timeout: 5000 }, async () => {
  const encoder = spawn(process.execPath, ["-e", "setTimeout(() => { process.stderr.write('bad codec'); process.exitCode = 1; }, 100)"], {
    stdio: ["pipe", "ignore", "pipe"]
  });
  let backpressure = false;
  const write = encoder.stdin.write.bind(encoder.stdin);
  encoder.stdin.write = chunk => {
    const result = write(chunk);
    if (!result) backpressure = true;
    return result;
  };
  await assert.rejects(pipeFramesToEncoder(encoder, 2, () => Buffer.alloc(1024 * 1024)), /ffmpeg failed \(1\):.*bad codec/);
  assert.equal(backpressure, true);
  assert.equal(encoder.stdin.listenerCount("drain"), 0);
});

test("pipeFramesToEncoder rejects when the encoder exits early with success", { timeout: 5000 }, async () => {
  const encoder = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: ["pipe", "ignore", "pipe"] });
  await assert.rejects(pipeFramesToEncoder(encoder, 1, () => new Promise(() => {})), /ffmpeg exited early \(0\)/);
});

test("pipeFramesToEncoder handles a capture rejection after encoder failure", { timeout: 5000 }, async () => {
  const encoder = spawn(process.execPath, ["-e", "process.stderr.write('bad codec'); process.exitCode = 1"], {
    stdio: ["pipe", "ignore", "pipe"]
  });
  let rejectFrame;
  const frame = new Promise((resolve, reject) => { rejectFrame = reject; });
  const unhandled = [];
  const onUnhandled = error => { unhandled.push(error); };
  process.on("unhandledRejection", onUnhandled);
  try {
    await assert.rejects(pipeFramesToEncoder(encoder, 1, () => frame), /ffmpeg failed \(1\):.*bad codec/);
    rejectFrame(new Error("page closed"));
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("pipeFramesToEncoder writes every frame", { timeout: 5000 }, async () => {
  const encoder = spawn(process.execPath, ["-e", "let data = ''; process.stdin.on('data', chunk => data += chunk); process.stdin.on('end', () => { process.stdout.write(data); });"], {
    stdio: ["pipe", "pipe", "pipe"]
  });
  let output = "";
  encoder.stdout.on("data", chunk => { output += chunk; });
  await pipeFramesToEncoder(encoder, 3, frame => Buffer.from(String(frame)));
  assert.equal(output, "012");
  assert.equal(encoder.listenerCount("error"), 0);
  assert.equal(encoder.listenerCount("close"), 0);
});

test("pipeFramesToEncoder rejects immediately when the encoder already closed", { timeout: 5000 }, async () => {
  const encoder = spawn(process.execPath, ["-e", "process.exit(1)"], { stdio: ["pipe", "ignore", "pipe"] });
  await new Promise(resolve => encoder.once("close", resolve));
  let captured = 0;
  await assert.rejects(pipeFramesToEncoder(encoder, 2, () => { captured++; return Buffer.alloc(4); }), /ffmpeg failed \(1\):/);
  assert.equal(captured, 0);
});
