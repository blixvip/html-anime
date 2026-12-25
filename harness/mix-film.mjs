import { readFile, mkdir, rename, rm, stat, copyFile } from "node:fs/promises";
import { resolve, relative, isAbsolute, dirname } from "node:path";
import { run, validateProbe, validateTimeline } from "./assemble-film.mjs";
import { isMain } from "./is-main.js";

export const SAMPLE_RATE = 48000;

/**
 * Check the timeline's audio cues and return them with a source path and a start in samples.
 * Cue files must stay inside the audio directory.
 */
export function resolveCues(film, audioDirectory) {
  const cues = film.audio ?? [];
  if (!Array.isArray(cues)) throw new Error("Timeline audio must be an array");
  const root = resolve(audioDirectory);
  return cues.map((cue, i) => {
    const where = `Audio cue ${i + 1}`;
    if (typeof cue?.file !== "string" || !cue.file.trim()) throw new Error(`${where}: file required`);
    const source = resolve(root, cue.file);
    const inside = relative(root, source);
    if (isAbsolute(cue.file) || !inside || /^\.\.([\\/]|$)/.test(inside) || isAbsolute(inside))
      throw new Error(`${where}: ${cue.file} is outside the audio directory`);
    if (!Number.isInteger(cue.startFrame) || cue.startFrame < 0 || cue.startFrame >= film.totalFrames)
      throw new Error(`${where}: startFrame must be a whole frame from 0 to ${film.totalFrames - 1}`);
    const gainDb = cue.gainDb ?? 0;
    if (!Number.isFinite(gainDb)) throw new Error(`${where}: gainDb must be a number`);
    return { file: cue.file, source, gainDb, startSample: Math.round(cue.startFrame * SAMPLE_RATE / film.fps) };
  });
}

/** FFmpeg arguments that copy the picture and lay every cue on one stereo track as long as the film. */
export function mixArgs(film, cues, input, output) {
  const totalSamples = Math.round(film.totalFrames * SAMPLE_RATE / film.fps);
  // Input 0 is the film, so cue i is input i + 1. Offsets are in samples, not rounded milliseconds.
  const chains = cues.map((cue, i) =>
    `[${i + 1}:a:0]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,` +
    `asetpts=N/SR/TB,volume=${cue.gainDb}dB,adelay=${cue.startSample}S|${cue.startSample}S,` +
    `apad=whole_len=${totalSamples},atrim=end_sample=${totalSamples}[cue${i}]`);
  const labels = cues.map((_, i) => `[cue${i}]`).join("");
  // amix divides by the number of inputs. They all run the full length, so one fixed gain restores the levels.
  chains.push(`${labels}amix=inputs=${cues.length}:duration=longest,volume=${cues.length}[mix]`);
  return ["-y", "-i", input, ...cues.flatMap(cue => ["-i", cue.source]),
    "-filter_complex", chains.join(";"), "-map", "0:v:0", "-map", "[mix]",
    "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", output];
}

/** The mixed film keeps the assembled picture and gains exactly one 48 kHz stereo track of the same length. */
export function validateMixedProbe(probe, film) {
  const audio = (probe.streams ?? []).filter(s => s.codec_type === "audio");
  const picture = (probe.streams ?? []).filter(s => s.codec_type !== "audio");
  validateProbe({ ...probe, streams: picture }, { id: "mixed film", frames: film.totalFrames }, film);
  if (audio.length !== 1) throw new Error(`mixed film: expected 1 audio stream, got ${audio.length}`);
  const [{ sample_rate, channels, channel_layout, duration }] = audio;
  if (Number(sample_rate) !== SAMPLE_RATE)
    throw new Error(`mixed film: incorrect sample rate (expected ${SAMPLE_RATE}, got ${sample_rate})`);
  if (channels !== 2 || channel_layout !== "stereo")
    throw new Error(`mixed film: incorrect channel layout (expected stereo, got ${channel_layout ?? `${channels} channels`})`);
  const expected = film.totalFrames / film.fps;
  // AAC is stored in 1024-sample packets, so allow up to one video frame of difference.
  if (!(Math.abs(Number(duration) - expected) <= 1 / film.fps))
    throw new Error(`mixed film: incorrect audio duration (expected ${expected}s, got ${duration ?? "none"})`);
}

/** Mix the timeline's audio cues onto an assembled silent film. Without cues the film is copied unchanged. */
export async function mixFilm(timelinePath, filmPath, audioDirectory, outputPath, options = {}) {
  const runCommand = options.runCommand ?? run;
  const film = JSON.parse(await readFile(resolve(timelinePath), "utf8"));
  validateTimeline(film);
  const input = resolve(filmPath), out = resolve(outputPath);
  if (input === out) throw new Error("Output must be a different file from the assembled film");
  const cues = resolveCues(film, audioDirectory);
  for (const cue of cues)
    if (!(await stat(cue.source).catch(() => null))?.isFile()) throw new Error(`Audio file not found: ${cue.source}`);

  const probe = async path =>
    JSON.parse(await runCommand("ffprobe", ["-v", "error", "-show_streams", "-of", "json", path]));
  validateProbe(await probe(input), { id: "assembled film", frames: film.totalFrames }, film);
  for (const cue of cues)
    if (!(await probe(cue.source)).streams?.some(s => s.codec_type === "audio"))
      throw new Error(`${cue.file}: no audio stream`);

  await mkdir(dirname(out), { recursive: true });
  if (!cues.length) {
    await copyFile(input, out);
    return { path: out, cues: 0 };
  }
  // Replace the output only once the mix has passed its checks.
  const partial = `${out}.partial.mp4`;
  try {
    await runCommand("ffmpeg", mixArgs(film, cues, input, partial));
    validateMixedProbe(await probe(partial), film);
    await rename(partial, out);
  } finally {
    await rm(partial, { force: true });
  }
  return { path: out, cues: cues.length };
}

if (isMain(import.meta.url)) {
  const [timeline, film, audioDir, output] = process.argv.slice(2);
  if (!timeline || !film || !audioDir || !output) {
    console.error("Usage: node harness/mix-film.mjs <timeline.json> <assembled.mp4> <audio-dir> <output.mp4>");
    process.exitCode = 2;
  } else {
    mixFilm(timeline, film, audioDir, output)
      .then(({ path, cues }) => console.log(cues
        ? `Film mixed with ${cues} audio cue(s): ${path}`
        : `No audio cues in the timeline, so the film stays silent: ${path}`))
      .catch(err => { console.error(err.message); process.exitCode = 1; });
  }
}
