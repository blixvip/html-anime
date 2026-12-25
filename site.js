import { SCRIPTS, compileBrief } from "./harness/compile.js";

document.body.classList.add("is-live");

const form = document.querySelector("#sheet");
const out = document.querySelector("#out");
const status = document.querySelector("#status");
const copySheet = document.querySelector("#copy-sheet");
const copyCommand = document.querySelector("#copy-command");
const command = document.querySelector("#command");
const agentNote = document.querySelector("#agent-note");

const AGENTS = {
  claude: {
    note: "Claude Code reads CLAUDE.md, then the skills.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\nclaude",
  },
  codex: {
    note: "Codex reads AGENTS.md, then the skills.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\ncodex",
  },
  cursor: {
    note: "Cursor reads .cursor/rules/html-anime.mdc. Paste the sheet into Agent.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\ncursor .",
  },
  grok: {
    note: "Grok reads AGENTS.md, then the skills.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\ngrok",
  },
  opencode: {
    note: "OpenCode reads AGENTS.md, then the skills.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\nopencode",
  },
  gemini: {
    note: "Gemini CLI reads GEMINI.md, then the skills.",
    command: "git clone https://github.com/blixvip/html-anime.git\ncd html-anime\ngemini",
  },
};

function paintSwatches() {
  for (const chip of document.querySelectorAll(".chip")) {
    const script = SCRIPTS[chip.dataset.script];
    const swatch = chip.querySelector(".swatch");
    swatch.style.background = script.colors.sky;
    swatch.style.boxShadow = `inset 0 0 0 3px ${script.colors.accent}`;
  }
}

function readForm() {
  const data = new FormData(form);
  return {
    logline: data.get("logline"),
    dialogue: data.get("dialogue"),
    seconds: data.get("seconds"),
    aspect: data.get("aspect"),
    script: data.get("script"),
    agent: data.get("agent"),
  };
}

function renderSheet() {
  const values = readForm();
  const brief = compileBrief(values);
  const agent = AGENTS[values.agent] || AGENTS.claude;
  agentNote.textContent = agent.note;
  command.textContent = agent.command;
  if (!brief.ok) {
    out.textContent = brief.error;
    copySheet.disabled = true;
    status.dataset.kind = "err";
    status.textContent = brief.error;
    return;
  }
  out.textContent = brief.markdown;
  copySheet.disabled = false;
  status.textContent = "";
  status.dataset.kind = "";
}

const copyTimers = new WeakMap();

async function copyText(text, button, target, message, fallbackMessage) {
  try {
    await navigator.clipboard.writeText(text);
    const previous = button.dataset.label ?? button.textContent;
    button.dataset.label = previous;
    button.textContent = "Copied";
    status.dataset.kind = "";
    status.textContent = message;
    window.clearTimeout(copyTimers.get(button));
    copyTimers.set(button, window.setTimeout(() => {
      button.textContent = previous;
    }, 1600));
  } catch {
    status.dataset.kind = "err";
    status.textContent = fallbackMessage;
    const range = document.createRange();
    range.selectNodeContents(target);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
}

form.addEventListener("submit", (event) => event.preventDefault());
form.addEventListener("input", renderSheet);
copySheet.addEventListener("click", () => {
  const brief = compileBrief(readForm());
  if (!brief.ok) return;
  copyText(
    brief.markdown,
    copySheet,
    out,
    "Sheet copied. Paste it as the first message.",
    "Clipboard blocked. Select the sheet and copy it.",
  );
});
copyCommand.addEventListener("click", () => {
  const agent = AGENTS[readForm().agent] || AGENTS.claude;
  copyText(
    agent.command,
    copyCommand,
    command,
    "Command copied.",
    "Clipboard blocked. Select the command and copy it.",
  );
});

paintSwatches();

const params = new URLSearchParams(location.search);
for (const name of ["aspect", "script", "seconds", "agent"]) {
  const value = params.get(name);
  if (!value) continue;
  const radio = form.querySelector(`input[name="${name}"][value="${CSS.escape(value)}"]`);
  if (radio) radio.checked = true;
}
renderSheet();

const film = document.querySelector(".film");
for (const still of document.querySelectorAll(".still")) {
  still.addEventListener("click", () => {
    film.currentTime = Number(still.dataset.time);
    const started = film.play();
    if (started) started.catch(() => {});
    for (const item of document.querySelectorAll(".still")) {
      item.classList.toggle("is-on", item === still);
    }
  });
}
