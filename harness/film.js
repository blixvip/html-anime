import { compileBrief, FPS, ASPECTS } from "./compile.js";
import { validateManifest } from "./validate-manifest.js";

// The only directory `npm run film:render` reads and `film:preview` writes: <FILM_DIR>/<shot.id>/index.html.
const FILM_DIR = "build/preview";

/**
 * Compile a film manifest into consecutive html-anime shot sheets.
 * This creates a production plan, not rendered video.
 */
export function compileFilm(manifest) {
  validateManifest(manifest);
  const { title, aspect = "16:9", script = "indigo", scenes, characters = [] } = manifest;
  const ids = new Set();
  for (const character of characters) {
    if (ids.has(character.id))
      throw new Error("Character IDs must be unique, lowercase and nonempty");
    ids.add(character.id);
  }
  let cursor = 0;
  const shots = scenes.map((scene, i) => {
    if (scene.characters?.some(id => !ids.has(id)))
      throw new Error(`Scene ${i + 1}: unknown character reference`);
    const id = `scene-${String(i + 1).padStart(3, "0")}`;
    const result = compileBrief({
      logline: scene.logline, seconds: scene.seconds, aspect,
      script: scene.script ?? script, dialogue: scene.dialogue ?? "",
      buildPath: `${FILM_DIR}/${id}/index.html`, filmScene: true
    });
    if (!result.ok) throw new Error(`Scene ${i + 1}: ${result.error}`);
    const startFrame = cursor;
    cursor += result.frames;
    return {
      id,
      startFrame, endFrame: cursor, frames: result.frames,
      seconds: result.seconds, characterIds: scene.characters ?? [],
      sheet: result.markdown, slug: result.slug
    };
  });
  return {
    version: 1, title: title.trim(), fps: FPS, aspect,
    width: ASPECTS[aspect].w, height: ASPECTS[aspect].h,
    totalFrames: cursor, totalSeconds: cursor / FPS,
    characters, shots
  };
}
