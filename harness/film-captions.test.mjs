import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = path => readFile(new URL(`../${path}`, import.meta.url), "utf8");
const FILM_SECONDS = 80;

test("the film has a heading, valid captions and a matching transcript", async () => {
  const theater = (await read("index.html")).match(/<section class="theater" id="film">[\s\S]*?<\/section>/)[0];
  assert.match(theater, /<h2>[^<]+<\/h2>/);
  const src = theater.match(/<track kind="captions" src="([^"]+)" srclang="en"/)[1];

  const [header, ...blocks] = (await read(src)).trim().split(/(?:\r?\n){2,}/);
  assert.equal(header, "WEBVTT");
  let previousEnd = 0;
  const captions = blocks.filter(block => !block.startsWith("NOTE")).map(block => {
    const [timing, ...text] = block.split(/\r?\n/);
    const [, m1, s1, m2, s2] = timing.match(/^(\d\d):(\d\d\.\d{3}) --> (\d\d):(\d\d\.\d{3})( |$)/);
    const start = m1 * 60 + Number(s1), end = m2 * 60 + Number(s2);
    assert.ok(start >= previousEnd && end > start && end <= FILM_SECONDS, timing);
    previousEnd = end;
    return text.join(" ");
  });

  const transcript = [...theater.matchAll(/<li>(.*?)<\/li>/g)].map(([, line]) =>
    line.replace(/<b>(.*?)<\/b>/, (_, speaker) => speaker.toUpperCase()));
  assert.ok(captions.length > 0);
  assert.deepEqual(transcript, captions);
});
