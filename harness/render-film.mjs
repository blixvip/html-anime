#!/usr/bin/env node
/**
 * Render generated HyperFrames-compatible HTML shots into silent MP4s.
 * Dependencies: npm install; ffmpeg on PATH; Chromium installed.
 * Browser capture is deterministic: GSAP timeline.seek(frame / fps) before each screenshot.
 */
import { readFile, mkdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { validateTimeline, appendStderrTail } from "./assemble-film.mjs";
import { lintScenes } from "./lint-scene.mjs";

const require = createRequire(import.meta.url);

/**
 * Stop a failed shot's encoder, wait for it to close, then delete its partial output.
 * `closed` resolves on either "close" or "error" so spawn failures cannot hang cleanup.
 */
export async function discardPartialShot(encoder, destination, closed) {
  if (encoder) {
    if (!encoder.killed && encoder.exitCode === null && encoder.signalCode === null) encoder.kill("SIGKILL");
    if (closed) await closed;
  }
  if (destination) await rm(destination, { force: true });
}

export async function checkFfmpeg(command = "ffmpeg") {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["-version"], { stdio: "ignore" });
    child.once("error", err => reject(err.code === "ENOENT" ? new Error("ffmpeg not found on PATH") : err));
    child.once("close", (code, signal) => code === 0 ? resolve() : reject(new Error(`ffmpeg check failed (${code ?? signal})`)));
  });
}

export async function pipeFramesToEncoder(encoder, frameCount, captureFrame) {
  let stderr = "";
  const onStderr = chunk => { stderr = appendStderrTail(stderr, chunk); };
  encoder.stderr?.on("data", onStderr);
  encoder.stdin.on("error", () => {});
  const failure = (code, signal) => new Error(`ffmpeg failed (${code ?? signal}): ${stderr.slice(-1000)}`);
  const spawnError = err => err.code === "ENOENT" ? new Error("ffmpeg not found on PATH") : err;
  let finishedWriting = false;
  let aborted = false;
  let resolveExit;
  let rejectExit;
  let rejectAbort;
  const exit = new Promise((resolve, reject) => {
    resolveExit = resolve;
    rejectExit = reject;
  });
  exit.catch(() => {});
  const abort = new Promise((_resolve, reject) => {
    rejectAbort = reject;
  });
  abort.catch(() => {});
  const onError = err => {
    encoder.off("close", onClose);
    const wrapped = spawnError(err);
    aborted = true;
    rejectAbort(wrapped);
    rejectExit(wrapped);
  };
  const onClose = (code, signal) => {
    encoder.off("error", onError);
    if (code === 0) {
      if (!finishedWriting) {
        aborted = true;
        rejectAbort(new Error("ffmpeg exited early (0)"));
      }
      resolveExit();
    } else {
      const err = failure(code, signal);
      aborted = true;
      rejectAbort(err);
      rejectExit(err);
    }
  };
  const alreadyClosed =
    (encoder.exitCode !== null || encoder.signalCode !== null) &&
    encoder.stdin.destroyed &&
    (!encoder.stderr || encoder.stderr.destroyed);
  if (alreadyClosed) {
    onClose(encoder.exitCode, encoder.signalCode);
  } else {
    encoder.once("error", onError);
    encoder.once("close", onClose);
  }
  try {
    for (let frame = 0; frame < frameCount; frame++) {
      if (aborted || encoder.stdin.destroyed || encoder.stdin.writableEnded) await abort;
      const pendingFrame = Promise.resolve().then(() => captureFrame(frame));
      pendingFrame.catch(() => {});
      const png = await Promise.race([pendingFrame, abort]);
      if (aborted || encoder.stdin.destroyed || encoder.stdin.writableEnded) await abort;
      if (!encoder.stdin.write(png)) {
        let onDrain;
        const drain = new Promise(resolve => { onDrain = resolve; encoder.stdin.once("drain", onDrain); });
        try {
          await Promise.race([drain, abort]);
        } finally {
          encoder.stdin.off("drain", onDrain);
        }
      }
    }
    finishedWriting = true;
    if (!encoder.stdin.destroyed && !encoder.stdin.writableEnded) encoder.stdin.end();
    await exit;
  } finally {
    encoder.off("error", onError);
    encoder.off("close", onClose);
    encoder.stderr?.off("data", onStderr);
  }
}

export function validateRenderConfig(film) {
  validateTimeline(film);

  if (film.fps !== 24) throw new Error("Renderer currently supports 24 FPS only");
  if (film.width > 3840 || film.height > 3840) throw new Error("Canvas exceeds renderer limit");

  for (const shot of film.shots) {
    if (!Number.isFinite(shot.seconds) || shot.seconds <= 0 ||
        shot.seconds * film.fps !== shot.frames) {
      throw new Error(
        `${shot.id}: invalid seconds ${shot.seconds} for ${shot.frames} frames at ${film.fps} FPS`,
      );
    }
  }

  return true;
}

export function checkComposition(actual, shot, film) {
  const problems = [];
  if (!actual.id) {
    problems.push("data-composition-id root missing");
  } else if (!actual.hasTimeline) {
    problems.push(`no GSAP timeline registered under "${actual.id}"`);
  }
  if (actual.duration !== shot.seconds) {
    problems.push(`data-duration ${actual.duration} (expected ${shot.seconds})`);
  }
  if (actual.width !== film.width) {
    problems.push(`data-width ${actual.width} (expected ${film.width})`);
  }
  if (actual.height !== film.height) {
    problems.push(`data-height ${actual.height} (expected ${film.height})`);
  }
  return problems;
}

export async function renderShots(timelinePath, htmlDir, outputDir, options = {}) {
  const film = JSON.parse(await readFile(resolve(timelinePath), "utf8"));
  validateRenderConfig(film);
  await checkFfmpeg(options.ffmpegPath ?? "ffmpeg");
  await lintScenes(film.shots, htmlDir);
  const { chromium } = await import("playwright");
  const gsapSource = require.resolve("gsap/dist/gsap.min.js");
  const { readFile: read } = await import("node:fs/promises");
  const gsapCode = await read(gsapSource, "utf8");
  const output = resolve(outputDir);
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({
    headless: true,
    ...(options.chromiumPath ? { executablePath: options.chromiumPath } : {})
  });
  try {
    for (const shot of film.shots) {
      const page = await browser.newPage({
        viewport: { width: film.width, height: film.height },
        deviceScaleFactor: 1,
        reducedMotion: "reduce"
      });
      let encoder;
      let destination;
      let closed;
      try {
        // Supply pinned GSAP locally so rendering does not require network access.
        await page.route("**/gsap@*/dist/gsap.min.js",
          route => route.fulfill({ status: 200, contentType: "application/javascript", body: gsapCode }));
        await page.goto(pathToFileURL(join(resolve(htmlDir), shot.id, "index.html")).href, { waitUntil: "load" });
        await page.evaluate(() => document.fonts.ready);
        const actual = await page.evaluate(() => {
          const root = document.querySelector("[data-composition-id]");
          const id = root?.dataset.compositionId;
          return {
            id,
            duration: Number(root?.dataset.duration),
            width: Number(root?.dataset.width),
            height: Number(root?.dataset.height),
            hasTimeline: Boolean(id && window.__timelines?.[id])
          };
        });
        const problems = checkComposition(actual, shot, film);
        if (problems.length > 0) throw new Error(`${shot.id}: ${problems.join("; ")}`);
        destination = join(output, `${shot.id}.mp4`);
        encoder = spawn(options.ffmpegPath ?? "ffmpeg", [
          "-y", "-f", "image2pipe", "-framerate", String(film.fps),
          "-vcodec", "png", "-i", "pipe:0", "-an", "-c:v", "libx264",
          "-pix_fmt", "yuv420p", "-r", String(film.fps),
          "-frames:v", String(shot.frames), destination
        ], { stdio: ["pipe", "ignore", "pipe"] });
        closed = new Promise(resolve => {
          encoder.once("close", resolve);
          encoder.once("error", resolve);
        });
        await pipeFramesToEncoder(encoder, shot.frames, async frame => {
          await page.evaluate(({ id, time }) => {
            const tl = window.__timelines[id];
            tl.pause();
            tl.seek(time, false);
          }, { id: actual.id, time: frame / film.fps });
          return page.screenshot({ type: "png", animations: "allow" });
        });
        console.log(`Rendered ${shot.id}: ${shot.frames} frames`);
      } catch (error) {
        await discardPartialShot(encoder, destination, closed);
        throw error;
      } finally {
        await page.close();
      }
    }
  } finally {
    await browser.close();
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [timeline, htmlDir, outputDir] = process.argv.slice(2);
  if (!timeline || !htmlDir || !outputDir) {
    console.error("Usage: node harness/render-film.mjs <timeline.json> <html-scenes-dir> <output-dir>");
    process.exitCode = 2;
  } else {
    renderShots(timeline, htmlDir, outputDir, { chromiumPath: process.env.CHROMIUM_PATH })
      .then(dir => console.log(`Rendered shots in ${dir}`))
      .catch(err => { console.error(err.message); process.exitCode = 1; });
  }
}
