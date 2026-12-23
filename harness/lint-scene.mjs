#!/usr/bin/env node
/**
 * Static check of a scene's HTML against the determinism rules in
 * skills/html-anime-render/SKILL.md. It reads the file and never runs it.
 * It catches honest mistakes. It is not a sandbox for untrusted scenes.
 */
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(import.meta.url);
const gsapVersion = require("../package.json").dependencies.gsap;
export const PINNED_GSAP = `https://cdn.jsdelivr.net/npm/gsap@${gsapVersion}/dist/gsap.min.js`;

const CODE_RULES = [
  ["no-async", /\basync\b(?!\s*:)|\bawait\b|\bPromise\b|\b(?:setTimeout|setInterval|requestAnimationFrame|import)\s*\(/g],
  ["no-random", /\bMath\s*\.\s*random\b/g],
  ["no-clock", /\bDate\s*\.\s*now\b|\bperformance\s*\.\s*now\b|\bnew\s+Date\s*(?:\(\s*\)|(?![\s(]))/g],
  ["no-infinite-repeat", /\brepeat\s*:\s*-\s*1\b/g]
];
const SCRIPT_TYPES = new Set(["", "module", "text/javascript", "application/javascript"]);
const blank = text => text.replace(/[^\n]/g, " ");

/**
 * Blank out comments, strings and regular expressions, keeping every offset and line break,
 * so a rule never matches prose. Code inside `${}` in a template literal is kept.
 */
export function codeOnly(source) {
  let out = "";
  let last = "";
  const templates = [];
  const take = (end, keep = false) => {
    out += keep ? source.slice(out.length, end) : blank(source.slice(out.length, end));
  };
  const quoted = (from, quote) => {
    let i = from;
    while (i < source.length && source[i] !== quote && source[i] !== "\n") i += source[i] === "\\" ? 2 : 1;
    return Math.min(i + 1, source.length);
  };
  const template = from => {
    for (let i = from; i < source.length; i++) {
      if (source[i] === "\\") i++;
      else if (source[i] === "`") return i + 1;
      else if (source.startsWith("${", i)) { templates.push(0); return i + 2; }
    }
    return source.length;
  };
  while (out.length < source.length) {
    const i = out.length;
    const char = source[i];
    const end = (text, from) => { const at = source.indexOf(text, from); return at < 0 ? source.length : at + text.length; };
    if (source.startsWith("//", i)) take(end("\n", i));
    else if (source.startsWith("/*", i)) take(end("*/", i + 2));
    else if (char === '"' || char === "'") { take(quoted(i + 1, char)); last = '"'; }
    else if (char === "`") { take(template(i + 1)); last = '"'; }
    else if (char === "/" && (/[(,=:[!&|?{};+\-*%<>~^]|^$/.test(last) || /\breturn\s*$/.test(out))) {
      let j = i + 1;
      for (let set = false; j < source.length && source[j] !== "\n" && (set || source[j] !== "/"); j++) {
        if (source[j] === "\\") j++;
        else if (source[j] === "[") set = true;
        else if (source[j] === "]") set = false;
      }
      take(Math.min(j + 1, source.length)); last = '"';
    } else if (char === "}" && templates.at(-1) === 0) { templates.pop(); take(template(i + 1)); last = '"'; }
    else {
      if (templates.length && char === "{") templates[templates.length - 1]++;
      if (templates.length && char === "}") templates[templates.length - 1]--;
      if (/\S/.test(char)) last = char;
      take(i + 1, true);
    }
  }
  return out;
}

/** Offsets of `visibility` and `display` keys inside a GSAP to/from/fromTo/set call. */
function animatedVisibility(code, source) {
  const found = [];
  for (const call of code.matchAll(/\.\s*(?:to|from|fromTo|set)\s*\(/g)) {
    let depth = 1;
    let end = call.index + call[0].length;
    while (end < code.length && depth > 0) {
      if (code[end] === "(") depth++;
      else if (code[end] === ")") depth--;
      end++;
    }
    const args = source.slice(call.index, end);
    for (const key of args.matchAll(/(["']?)\b(?:visibility|display)\1\s*:/g)) {
      const at = call.index + key.index;
      // Bare keys survive codeOnly; quoted ones must be a whole string, not part of one.
      if (key[1] ? /[{,]\s*$/.test(code.slice(0, at)) : code[at] === source[at]) found.push(at);
    }
  }
  return found;
}

/** Returns [{ rule, line, text }] in source order; an empty list means the scene passes. */
export function lintScene(html) {
  const found = [];
  const report = (rule, offset) => {
    const line = html.slice(0, offset).split("\n").length;
    const text = html.split("\n")[line - 1].trim().slice(0, 160);
    if (!found.some(item => item.rule === rule && item.line === line)) found.push({ rule, line, text });
  };
  const visible = html.replace(/<!--[\s\S]*?-->/g, blank);
  for (const tag of visible.matchAll(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attribute = name => {
      const match = tag[1].match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
      return (match?.[1] ?? match?.[2] ?? match?.[3] ?? "").trim();
    };
    const src = attribute("src");
    if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(src) && src !== PINNED_GSAP) report("no-remote-script", tag.index);
    if (src || !SCRIPT_TYPES.has(attribute("type").toLowerCase())) continue;
    const start = tag.index + "<script>".length + tag[1].length;
    const code = codeOnly(tag[2]);
    for (const [rule, pattern] of CODE_RULES) {
      for (const match of code.matchAll(pattern)) report(rule, start + match.index);
    }
    for (const offset of animatedVisibility(code, tag[2])) report("no-animated-visibility", start + offset);
  }
  return found.sort((a, b) => a.line - b.line);
}

/** Lint every shot's index.html and throw one error that lists all of the problems. */
export async function lintScenes(shots, htmlDir) {
  const problems = [];
  for (const shot of shots) {
    const html = await readFile(join(resolve(htmlDir), shot.id, "index.html"), "utf8");
    for (const { rule, line, text } of lintScene(html)) problems.push(`${shot.id}/index.html:${line} ${rule}: ${text}`);
  }
  if (problems.length > 0) {
    throw new Error(`Scene HTML breaks the determinism rules in skills/html-anime-render/SKILL.md:\n${problems.join("\n")}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    console.error("Usage: node harness/lint-scene.mjs <scene.html> [...]");
    process.exitCode = 2;
  }
  for (const file of files) {
    try {
      for (const { rule, line, text } of lintScene(await readFile(file, "utf8"))) {
        console.error(`${file}:${line} ${rule}: ${text}`);
        process.exitCode = 1;
      }
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
    }
  }
}
