import { createRequire } from "node:module";

export const MANIFEST_SCHEMA = createRequire(import.meta.url)("./film-manifest.schema.json");

const ANNOTATIONS = ["$schema", "title", "description", "default"];
const KEYWORDS = ["type", "enum", "const", "pattern", "minItems", "items", "required", "properties", "additionalProperties"];

// Friendlier wording than the generic messages, keyed by path with array indexes removed.
const MESSAGES = {
  "": "Film manifest required",
  "version": `Unsupported manifest version: expected ${MANIFEST_SCHEMA.properties.version.const}`,
  "title": "Film title required",
  "aspect": "Unsupported aspect ratio",
  "script": "Unsupported color script",
  "scenes": "At least one scene required",
  "scenes[].seconds": "duration must be 8, 12 or 20 seconds",
  "scenes[].characters[]": "unknown character reference",
  "characters": "Characters must be an array",
  "characters[].id": "Character IDs must be unique, lowercase and nonempty"
};

const typeOf = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;

/** Return the first `{ path, message, unknownKey? }` that breaks the schema, or null. */
function firstError(value, schema, path) {
  // Fail loudly if the schema grows a keyword this small validator would otherwise ignore.
  for (const keyword of Object.keys(schema))
    if (!KEYWORDS.includes(keyword) && !ANNOTATIONS.includes(keyword))
      throw new Error(`Manifest schema uses unsupported keyword "${keyword}"`);

  if (schema.type) {
    const types = [schema.type].flat();
    if (!types.includes(typeOf(value))) {
      const expected = types.filter(type => type !== "null").join(" or ");
      return { path, message: `must be ${/^[aeiou]/.test(expected) ? "an" : "a"} ${expected}` };
    }
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const)
    return { path, message: `must be ${JSON.stringify(schema.const)}` };
  if (schema.enum && !schema.enum.includes(value))
    return { path, message: `must be one of ${schema.enum.filter(option => option !== null).join(", ")}` };
  if (schema.pattern && typeof value === "string" && !new RegExp(schema.pattern, "u").test(value))
    return { path, message: `must match ${schema.pattern}` };

  if (typeOf(value) === "array") {
    if (value.length < (schema.minItems ?? 0)) return { path, message: `needs at least ${schema.minItems} item(s)` };
    if (schema.items) {
      for (let i = 0; i < value.length; i++) {
        const error = firstError(value[i], schema.items, `${path}[${i}]`);
        if (error) return error;
      }
    }
  }
  if (typeOf(value) === "object") {
    const properties = schema.properties ?? {};
    const child = key => path ? `${path}.${key}` : key;
    // Unknown keys come first, so "scene" is reported as a typo and not as missing "scenes".
    if (schema.additionalProperties === false) {
      const unknownKey = Object.keys(value).find(key => !Object.hasOwn(properties, key));
      if (unknownKey !== undefined)
        return { path, unknownKey, message: `unknown field "${unknownKey}" (allowed: ${Object.keys(properties).join(", ")})` };
    }
    for (const key of schema.required ?? [])
      if (value[key] === undefined) return { path: child(key), message: "is required" };
    for (const [key, property] of Object.entries(properties)) {
      if (value[key] === undefined) continue;
      const error = firstError(value[key], property, child(key));
      if (error) return error;
    }
  }
  return null;
}

/**
 * Check a parsed manifest against film-manifest.schema.json and throw a readable error on the first problem.
 * Rules that JSON Schema cannot express, such as unique character ids, stay in compileFilm.
 */
export function validateManifest(manifest) {
  const error = firstError(manifest, MANIFEST_SCHEMA, "");
  if (!error) return;
  const [, list, index, rest = ""] = error.path.match(/^(scenes|characters)\[(\d+)\]\.?(.*)$/) ?? [];
  const where = list ? `${list === "scenes" ? "Scene" : "Character"} ${Number(index) + 1}: ` : "";
  if (error.unknownKey !== undefined) throw new Error(`${where || "Film manifest: "}${error.message}`);
  const custom = MESSAGES[error.path.replace(/\[\d+\]/g, "[]")];
  if (custom) throw new Error(where + custom);
  throw new Error(where + [list ? rest : error.path, error.message].filter(Boolean).join(" "));
}
