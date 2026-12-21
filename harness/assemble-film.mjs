import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";

/**
 * Assemble already-rendered silent MP4 shots. No shell evaluation is used.
 * Each input must have exact dimensions, FPS, and frame count.
 */
export const MAX_STDERR = 4000;

export function appendStderrTail(previous, chunk, limit = MAX_STDERR) {
  const next = previous + chunk.toString();
  return next.length > limit ? next.slice(-limit) : next;
}

function run(binary, args) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr = appendStderrTail(stderr, chunk); });
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolveRun(stdout) : reject(new Error(`${binary} exited ${code}: ${stderr.slice(-2500)}`)));
  });
}

export function parseRate(rate) {
  if (typeof rate !== "string" || !/^\d+(\/\d+)?$/.test(rate)) throw new Error(`Invalid frame rate ${JSON.stringify(rate)}`);
  const [a, b = "1"] = rate.split("/").map(Number);
  if (!b) throw new Error(`Invalid frame rate denominator in ${JSON.stringify(rate)}`);
  return a / b;
}

export function validateProbe(probe, shot, film) {
  const stream = probe.streams?.find(s => s.codec_type === "video");
  if (!stream) throw new Error(`${shot.id}: no video stream`);
  if (stream.width !== film.width || stream.height !== film.height)
    throw new Error(`${shot.id}: incorrect dimensions (expected ${film.width}x${film.height}, got ${stream.width}x${stream.height})`);
  let fps;
  try { fps = parseRate(stream.avg_frame_rate); }
  catch (err) { throw new Error(`${shot.id}: ${err.message}`); }
  if (Math.abs(fps - film.fps) > 0.001)
    throw new Error(`${shot.id}: incorrect FPS (expected ${film.fps}, got ${stream.avg_frame_rate})`);
  if (stream.nb_frames === undefined || Number(stream.nb_frames) !== shot.frames)
    throw new Error(`${shot.id}: incorrect frame count (expected ${shot.frames}, got ${stream.nb_frames ?? "none"})`);
  if (probe.streams.some(s => s.codec_type === "audio"))
    throw new Error(`${shot.id}: shot must be silent; mix audio after assembly`);
}

export function validateTimeline(film) {
  if (!film || !Number.isInteger(film.fps) || film.fps <= 0 ||
      !Number.isInteger(film.width) || film.width <= 0 ||
      !Number.isInteger(film.height) || film.height <= 0 ||
      !Array.isArray(film.shots) || !film.shots.length) throw new Error("Invalid timeline");
  let cursor = 0;
  const seenIds = new Set();
  for (const shot of film.shots) {
    if (typeof shot !== "object" || shot === null) throw new Error("Invalid timeline");
    if (!/^scene-\d{3,}$/.test(shot.id) || shot.startFrame !== cursor ||
        !Number.isInteger(shot.frames) || shot.frames <= 0 ||
        shot.endFrame !== cursor + shot.frames) throw new Error("Noncontiguous timeline");
    if (seenIds.has(shot.id)) throw new Error(`Duplicate shot id: ${shot.id}`);
    seenIds.add(shot.id);
    cursor = shot.endFrame;
  }
  if (cursor !== film.totalFrames) throw new Error("Total frame mismatch");
  return true;
}

export async function assembleFilm(timelinePath, shotsDirectory, outputPath, options = {}) {
  const runCommand = options.runCommand ?? run;
  const keepParts = options.keepParts ?? process.env.HTML_ANIME_KEEP_PARTS === "1";
  const film = JSON.parse(await readFile(resolve(timelinePath), "utf8"));
  validateTimeline(film);
  const out = resolve(outputPath);
  await mkdir(resolve(out, ".."), { recursive: true });
  const normalized = [];
  for (const shot of film.shots) {
    const source = join(resolve(shotsDirectory), `${shot.id}.mp4`);
    const raw = await runCommand("ffprobe", ["-v", "error", "-show_streams", "-of", "json", source]);
    validateProbe(JSON.parse(raw), shot, film);
    normalized.push(source);
  }
  // Concat demuxer requires matching encoding parameters; re-encode each input
  // into an identical H.264 stream to avoid codec/timebase discontinuities.
  const temporaryDir = resolve(out + ".parts");
  // Clear parts from an earlier run first, so a crash cannot leave stale files
  // to be concatenated into this film.
  await rm(temporaryDir, { recursive: true, force: true });
  await mkdir(temporaryDir, { recursive: true });
  try {
    const parts = [];
    for (let i = 0; i < normalized.length; i++) {
      const part = join(temporaryDir, `part-${String(i).padStart(3, "0")}.mp4`);
      await runCommand("ffmpeg", ["-y", "-i", normalized[i], "-an", "-vf", `fps=${film.fps},format=yuv420p`,
        "-c:v", "libx264", "-preset", "medium", "-crf", "18",
        "-r", String(film.fps), "-video_track_timescale", String(film.fps * 1000),
        "-frames:v", String(film.shots[i].frames), part]);
      parts.push(part);
    }
    // Use concat filter, not a shell or user-controlled concat script.
    const args = ["-y"];
    for (const part of parts) args.push("-i", part);
    const labels = parts.map((_, i) => `[${i}:v:0]`).join("");
    args.push("-filter_complex", `${labels}concat=n=${parts.length}:v=1:a=0[outv]`,
      "-map", "[outv]", "-an", "-c:v", "libx264", "-crf", "18", "-preset", "medium",
      "-pix_fmt", "yuv420p", "-r", String(film.fps), "-frames:v", String(film.totalFrames), out);
    await runCommand("ffmpeg", args);
    const finalProbe = JSON.parse(await runCommand("ffprobe", ["-v", "error", "-show_streams", "-of", "json", out]));
    validateProbe(finalProbe, { id: "final", frames: film.totalFrames }, film);
    return out;
  } finally {
    if (!keepParts) await rm(temporaryDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [timeline, shotDir, output] = process.argv.slice(2);
  if (!timeline || !shotDir || !output) {
    console.error("Usage: node harness/assemble-film.mjs <timeline.json> <rendered-shots-dir> <output.mp4>");
    process.exitCode = 2;
  } else {
    assembleFilm(timeline, shotDir, output)
      .then(path => console.log(`Film assembled: ${path}`))
      .catch(err => { console.error(err.message); process.exitCode = 1; });
  }
}
