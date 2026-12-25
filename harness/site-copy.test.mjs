import test, { afterEach, before, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

class FakeClassList {
  constructor() {
    this.values = new Set();
  }

  add(...names) {
    for (const name of names) this.values.add(name);
  }

  toggle(name, force) {
    if (force === undefined) {
      if (this.values.has(name)) this.values.delete(name);
      else this.values.add(name);
      return;
    }
    if (force) this.values.add(name);
    else this.values.delete(name);
  }
}

class FakeElement {
  constructor(tagName = "div") {
    this.tagName = tagName;
    this.dataset = {};
    this.style = { setProperty() {} };
    this.classList = new FakeClassList();
    this.children = [];
    this.listeners = new Map();
    this.textContent = "";
    this.value = "";
    this.disabled = false;
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(listener);
  }

  append(child) {
    this.children.push(child);
  }

  querySelector() {
    return null;
  }

  click() {
    for (const listener of this.listeners.get("click") ?? []) listener();
  }
}

const selectors = [
  "#sheet",
  "#out",
  "#status",
  "#copy-sheet",
  "#copy-command",
  "#command",
  "#agent-note",
  ".film",
];

const elements = new Map(selectors.map((selector) => [selector, new FakeElement()]));
elements.get("#copy-sheet").textContent = "Copy sheet";
elements.get("#copy-command").textContent = "Copy command";
elements.get(".film").play = () => Promise.resolve();

let rangeTarget = null;
let selectionRange = null;
let clipboardRejects = false;
let clipboardWrites = [];
let timers = new Map();
let nextTimerId = 1;
let intervals = 0;
const formValues = {
  logline: "On a roof in the rain, a red moon opens and a line of light falls.",
  dialogue: "The rain hid the sound of the blade.",
  seconds: "8",
  aspect: "16:9",
  script: "indigo",
  agent: "claude",
};

class FakeFormData {
  get(name) {
    return formValues[name];
  }
}

const documentStub = {
  body: new FakeElement("body"),
  hidden: false,
  querySelector(selector) {
    return elements.get(selector) ?? null;
  },
  querySelectorAll() {
    return [];
  },
  createElement(tagName) {
    return new FakeElement(tagName);
  },
  addEventListener() {},
  createRange() {
    return {
      selectNodeContents(node) {
        rangeTarget = node;
      },
    };
  },
};

const windowStub = {
  setInterval() {
    intervals += 1;
    return intervals;
  },
  setTimeout(callback, delay) {
    const id = nextTimerId++;
    timers.set(id, { callback, delay, cleared: false });
    return id;
  },
  clearTimeout(id) {
    const timer = timers.get(id);
    if (timer) timer.cleared = true;
  },
};

Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  writable: true,
  value: {
    clipboard: {
      async writeText(text) {
        if (clipboardRejects) throw new Error("clipboard blocked");
        clipboardWrites.push(text);
      },
    },
  },
});
globalThis.window = windowStub;
globalThis.document = documentStub;
globalThis.location = { search: "" };
globalThis.CSS = { escape: (value) => value };
globalThis.FormData = FakeFormData;
globalThis.getSelection = () => ({
  removeAllRanges() {},
  addRange(range) {
    selectionRange = range;
  },
});

before(async () => {
  await import("../site.js");
});

beforeEach(() => {
  clipboardRejects = false;
  clipboardWrites = [];
  timers = new Map();
  nextTimerId = 1;
  rangeTarget = null;
  selectionRange = null;
  elements.get("#copy-sheet").textContent = "Copy sheet";
  elements.get("#copy-command").textContent = "Copy command";
  delete elements.get("#copy-sheet").dataset.label;
  delete elements.get("#copy-command").dataset.label;
  const status = elements.get("#status");
  status.textContent = "";
  status.dataset.kind = "";
});

afterEach(() => {
  for (const timer of timers.values()) timer.callback();
});

const flush = () => new Promise((resolve) => setImmediate(resolve));

function advanceTimers() {
  const pending = [...timers.values()];
  timers = new Map();
  for (const timer of pending) {
    if (!timer.cleared) timer.callback();
  }
}

test("loading the page starts no interval", () => {
  assert.equal(intervals, 0);
});

test("every agent in the picker has its own note and command, matching the README", async () => {
  const [html, readme] = await Promise.all(["index.html", "README.md"].map((file) =>
    readFile(new URL(`../${file}`, import.meta.url), "utf8")));
  const agents = [...html.matchAll(/name="agent" value="([^"]+)"/g)].map((match) => match[1]);
  const rows = [...readme.matchAll(/^\| [^|]+ \| `([^`]+)` \| `([^`]+)` \|\r?$/gm)];
  assert.ok(agents.includes("opencode") && agents.includes("gemini"));
  assert.equal(rows.length, agents.length);
  try {
    for (const [i, agent] of agents.entries()) {
      const [, file, open] = rows[i];
      assert.equal(open.split(" ")[0], agent);
      formValues.agent = agent;
      for (const listener of elements.get("#sheet").listeners.get("input")) listener();
      assert.ok(elements.get("#command").textContent.endsWith(`\n${open}`), `${agent} opens with ${open}`);
      assert.ok(elements.get("#agent-note").textContent.includes(` reads ${file}`), `${agent} reads ${file}`);
    }
  } finally {
    formValues.agent = "claude";
  }
});

test("double clicking a copy button restores its original label", async () => {
  for (const selector of ["#copy-sheet", "#copy-command"]) {
    const button = elements.get(selector);
    const original = button.textContent;

    button.click();
    await flush();
    assert.equal(button.textContent, "Copied");

    button.click();
    await flush();
    assert.equal(button.textContent, "Copied");

    advanceTimers();
    assert.equal(button.textContent, original);
  }
});

test("blocked Copy command selects the command text and points at the command", async () => {
  clipboardRejects = true;
  const commandButton = elements.get("#copy-command");

  commandButton.click();
  await flush();

  const status = elements.get("#status");
  assert.equal(status.dataset.kind, "err");
  assert.equal(status.textContent, "Clipboard blocked. Select the command and copy it.");
  assert.equal(rangeTarget, elements.get("#command"));
  assert.ok(selectionRange);
  assert.equal(commandButton.textContent, "Copy command");
});

test("blocked Copy sheet selects the sheet text and points at the sheet", async () => {
  clipboardRejects = true;
  const sheetButton = elements.get("#copy-sheet");

  sheetButton.click();
  await flush();

  const status = elements.get("#status");
  assert.equal(status.dataset.kind, "err");
  assert.equal(status.textContent, "Clipboard blocked. Select the sheet and copy it.");
  assert.equal(rangeTarget, elements.get("#out"));
  assert.ok(selectionRange);
  assert.equal(sheetButton.textContent, "Copy sheet");
});