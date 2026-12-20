import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const gsapCode = readFileSync(require.resolve("gsap/dist/gsap.min.js"), "utf8");
const roofHtmlPath = new URL("../films/roof/index.html", import.meta.url);

function parseCssRules(css) {
  const cleaned = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/@font-face\s*\{[^}]*\}/g, "");
  const rules = [];
  for (const match of cleaned.matchAll(/([^{}]+)\{([^{}]+)\}/g)) {
    const selectors = match[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const decls = {};
    for (const part of match[2].split(";")) {
      const colon = part.indexOf(":");
      if (colon === -1) continue;
      decls[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim();
    }
    for (const selector of selectors) {
      rules.push({ selector, decls });
    }
  }
  return rules;
}

function makeElement(tag, id = "", className = "", inlineCss = "") {
  const style = {
    cssText: inlineCss,
    opacity: "",
    transform: "",
    transformOrigin: "",
    perspective: "",
    display: "",
    setProperty(key, value) {
      this[key] = String(value);
    },
    getPropertyValue(key) {
      return this[key] ?? "";
    },
    removeProperty(key) {
      this[key] = "";
    },
  };
  if (inlineCss) {
    for (const part of inlineCss.split(";")) {
      const colon = part.indexOf(":");
      if (colon !== -1) {
        style[part.slice(0, colon).trim().toLowerCase()] = part.slice(colon + 1).trim();
      }
    }
  }
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    id,
    className,
    style,
    offsetWidth: 100,
    offsetHeight: 100,
    getAttribute(key) {
      return key === "style" ? style.cssText : null;
    },
    setAttribute() {},
    dataset: {},
    children: [],
    parentNode: null,
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      this.children = this.children.filter((node) => node !== child);
      child.parentNode = null;
      return child;
    },
    insertBefore(child) {
      return this.appendChild(child);
    },
    cloneNode() {
      return makeElement(tag, id, className, style.cssText);
    },
    getBBox() {
      return { x: 0, y: 0, width: 100, height: 100 };
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 };
    },
    getScreenCTM() {
      return {
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0,
        inverse() {
          return this;
        },
      };
    },
  };
}

function matchesCompound(el, compound) {
  const tokens = compound.match(/(?:#[\w-]+|\.[\w-]+|^[a-zA-Z][\w-]*)/g);
  if (!tokens || tokens.join("") !== compound) return false;
  return tokens.every((tok) => {
    if (tok.startsWith("#")) return el.id === tok.slice(1);
    if (tok.startsWith(".")) return el.className.split(/\s+/).includes(tok.slice(1));
    return el.tagName.toLowerCase() === tok.toLowerCase();
  });
}

function matchesSelector(el, selector) {
  const parts = selector.trim().split(/\s+/);
  if (!matchesCompound(el, parts[parts.length - 1])) return false;
  let current = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (current && !matchesCompound(current, parts[i])) {
      current = current.parentNode;
    }
    if (!current) return false;
    current = current.parentNode;
  }
  return true;
}

function selectorSpecificity(selector) {
  let score = 0;
  for (const part of selector.trim().split(/\s+/)) {
    const tokens = part.match(/(?:#[\w-]+|\.[\w-]+|^[a-zA-Z][\w-]*)/g) ?? [];
    for (const tok of tokens) {
      if (tok.startsWith("#")) score += 100;
      else if (tok.startsWith(".")) score += 10;
      else score += 1;
    }
  }
  return score;
}

function loadRoofTimeline(html) {
  const styleMatch = html.match(/<style>([\s\S]*?)<\/style>/);
  assert.ok(styleMatch, "roof film contains a <style> block");
  const cssRules = parseCssRules(styleMatch[1]);

  const inlineScript = [...html.matchAll(/<script(?:\s+[^>]*)?>([\s\S]*?)<\/script>/g)]
    .map((m) => m[1])
    .find((s) => s.trim().length > 0);
  assert.ok(inlineScript, "roof film contains an inline timeline <script>");

  const rootEl = makeElement("html");
  const bodyEl = makeElement("body");
  rootEl.appendChild(bodyEl);

  const elements = [];
  const stack = [bodyEl];
  for (const match of html.matchAll(/<(\/?)([a-zA-Z0-9-]+)([^>]*)>/g)) {
    const isClosing = match[1] === "/";
    const tag = match[2].toLowerCase();
    if (["html", "head", "meta", "title", "style", "script", "body"].includes(tag)) continue;
    if (isClosing) {
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = match[3];
    const selfClosing = attrs.trimEnd().endsWith("/");
    const id = attrs.match(/\bid="([^"]*)"/)?.[1] ?? "";
    const cls = attrs.match(/\bclass="([^"]*)"/)?.[1] ?? "";
    const sty = attrs.match(/\bstyle="([^"]*)"/)?.[1] ?? "";
    const el = makeElement(tag, id, cls, sty);
    for (const attrMatch of attrs.matchAll(/\bdata-([a-z-]+)="([^"]*)"/g)) {
      const camel = attrMatch[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      el.dataset[camel] = attrMatch[2];
    }
    stack[stack.length - 1].appendChild(el);
    elements.push(el);
    if (!selfClosing) stack.push(el);
  }

  function getCssDefault(el, prop) {
    let bestSpec = -1;
    let bestVal = null;
    for (const rule of cssRules) {
      if (matchesSelector(el, rule.selector) && prop in rule.decls) {
        const spec = selectorSpecificity(rule.selector);
        if (spec >= bestSpec) {
          bestSpec = spec;
          bestVal = rule.decls[prop];
        }
      }
    }
    return bestVal;
  }

  const ctx = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => setTimeout(cb, 16),
    cancelAnimationFrame: clearTimeout,
    performance: { now: () => Date.now() },
    document: {
      nodeType: 9,
      documentElement: rootEl,
      body: bodyEl,
      createElement: (tag) => makeElement(tag),
      createElementNS: (_ns, tag) => makeElement(tag),
      querySelectorAll: (sel) => elements.filter((el) => matchesSelector(el, sel)),
      querySelector: (sel) => elements.find((el) => matchesSelector(el, sel)) ?? null,
    },
    getComputedStyle(el) {
      const cssOpacity = getCssDefault(el, "opacity");
      const opacity = el.style.opacity !== "" ? String(el.style.opacity) : (cssOpacity ?? "1");
      return {
        opacity,
        transform: el.style.transform || getCssDefault(el, "transform") || "none",
        transformOrigin:
          el.style.transformOrigin || getCssDefault(el, "transform-origin") || "50% 50%",
        getPropertyValue(prop) {
          return this[prop] ?? (el.style[prop] || getCssDefault(el, prop) || "");
        },
      };
    },
  };
  ctx.window = ctx;
  ctx.self = ctx;

  vm.createContext(ctx);
  vm.runInContext(gsapCode, ctx);
  vm.runInContext(inlineScript, ctx);

  return {
    timeline: ctx.window.__timelines.roof,
    document: ctx.document,
    getComputedStyle: ctx.getComputedStyle,
  };
}

test("roof close-up clip #s2 stays hidden until its 5.9s cut and fades out at the end", () => {
  const html = readFileSync(roofHtmlPath, "utf8");
  const { timeline, document, getComputedStyle } = loadRoofTimeline(html);

  const s1 = document.querySelector("#s1");
  const s2 = document.querySelector("#s2");
  const dip = document.querySelector("#dip");
  assert.ok(s1 && s2 && dip, "#s1, #s2, and #dip elements exist");

  assert.equal(s1.dataset.start, "0");
  assert.equal(s1.dataset.duration, "6.15");
  assert.equal(s1.dataset.trackIndex, "1");
  assert.equal(s2.dataset.start, "5.9");
  assert.equal(s2.dataset.duration, "2.1");
  assert.equal(s2.dataset.trackIndex, "2");

  // Before the cut at 5.9s, #s2 must be hidden so it does not paint over #s1.
  for (const time of [0, 3.0, 5.89]) {
    timeline.seek(time, false);
    assert.equal(
      Number(getComputedStyle(s2).opacity),
      0,
      `#s2 should be hidden (opacity 0) at t=${time}s before its 5.9s cut`,
    );
  }

  // At 5.9s #s2 becomes visible under the #dip transition, which peaks at 6.0s.
  timeline.seek(5.9, false);
  assert.equal(Number(getComputedStyle(s2).opacity), 1, "#s2 should be visible at t=5.9s");

  timeline.seek(6.0, false);
  assert.equal(Number(getComputedStyle(dip).opacity), 1, "#dip should cover the cut at t=6.0s");

  // After #dip clears, #s2 remains visible until its final fade-out.
  timeline.seek(6.5, false);
  assert.equal(Number(getComputedStyle(dip).opacity), 0, "#dip should clear by t=6.5s");
  assert.equal(Number(getComputedStyle(s2).opacity), 1, "#s2 should be visible at t=6.5s");

  timeline.seek(8.0, false);
  assert.equal(Number(getComputedStyle(s2).opacity), 0, "#s2 should fade to 0 by t=8.0s");
});
