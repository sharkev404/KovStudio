// The conversation with Claude for one film.
// The member types in the editor; the app runs their own Claude Code in the style's workspace folder and turns
// what comes back into chat items: Claude's words, the steps it takes, its plan, and any stills or videos it makes.
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { engineId, engineInfo, isAgentRunning, letGo, runAgent, stopAgent, takeOn, tellAgent } from "./engines.js";
import { connectorNotes, describeConnectorTool, enabledConnectors, endGrant, grant, knownConnector, takeBlocked, takeCostCard, labConnectorNotes } from "./connectors.js";
import { describeStepMove, getLab, labNote, labPaths, setLabBusy, updateLab } from "./lab.js";
import { addRule, memoryNotes, takeRuleCard } from "./memory.js";
import { autonomyNotes } from "./kov.js";
import { log } from "./log.js";
import { ensureDir, userData } from "./paths.js";
import { forgetFilms, getProject, projectIdsOfStyle, projectPaths, refreshProject, updateProject } from "./projects.js";
import { store } from "./store.js";
import { kitNotes, setStyleBusy } from "./styles.js";
import { asNative, isInside } from "./win.js";

let emit = () => {};
export const setChatEmitter = (fn) => {
  emit = fn;
};
let afterRun = () => {};
/** Something to do each time Claude finishes a request (the preview checks whether a voice-over arrived). */
export const setAfterRun = (fn) => {
  afterRun = fn;
};

// What a chat belongs to: a film project, or a style being reverse-engineered (lab.js). The chat treats both alike;
// a lab project carries `lab: true`, has its own note from the app, and has no films to refresh.
const subjectOf = (id) => getProject(id) || getLab(id);
const updateSubject = (id, changes) => (getProject(id) ? updateProject(id, changes) : updateLab(id, changes));

setLabBusy((id) => isAgentRunning(id)); // the lab does not replace its kit's files while the AI works in one of its projects
setStyleBusy((styleId) => projectIdsOfStyle(styleId).some((id) => isAgentRunning(id))); // nor does a style, while the AI works in one of its films

const chats = new Map(); // projectId → items[]
const file = (id) => path.join(ensureDir(userData("chats")), `${id}.json`);
const saveTimers = new Map();

const load = (id) => {
  if (chats.has(id)) return chats.get(id);
  let items = [];
  try {
    items = JSON.parse(fs.readFileSync(file(id), "utf8"));
  } catch {}
  // a step that was still running when the app closed did not finish
  for (const it of items) {
    if ((it.kind === "step" || it.kind === "compact") && it.status === "running") it.status = "stopped";
    if (it.streaming) it.streaming = false;
    // a message that was still waiting to be read when the app closed was never read
    if (it.kind === "user" && it.pending) {
      it.pending = false;
      it.missed = true;
    }
  }
  chats.set(id, items);
  return items;
};

const save = (id) => {
  if (saveTimers.has(id)) return;
  saveTimers.set(
    id,
    setTimeout(() => {
      saveTimers.delete(id);
      try {
        fs.writeFileSync(file(id), JSON.stringify(chats.get(id) || []));
      } catch {}
    }, 400),
  );
};

/** Writes every chat that still waits to be saved (the app is quitting). */
export const flushChats = () => {
  for (const [id, timer] of saveTimers) {
    clearTimeout(timer);
    try {
      fs.writeFileSync(file(id), JSON.stringify(chats.get(id) || []));
    } catch {}
  }
  saveTimers.clear();
};

const add = (id, item) => {
  const it = { id: randomUUID(), at: Date.now(), ...item };
  load(id).push(it);
  emit({ projectId: id, op: "add", item: it });
  save(id);
  return it;
};

const patch = (id, item, changes) => {
  Object.assign(item, changes);
  emit({ projectId: id, op: "patch", id: item.id, patch: changes });
  save(id);
};

// What Claude is doing right now, per project, for the working line under the chat:
//   { phase: "starting" | "thinking" | "writing" | "tool" | "running" | "compacting", name, thought, since }
const activities = new Map();
const setActivity = (id, changes) => {
  const prev = activities.get(id);
  if (!prev) return;
  const next = { ...prev, ...changes };
  if (next.phase === prev.phase && next.name === prev.name && next.thought === prev.thought) return;
  activities.set(id, next);
  emit({ projectId: id, op: "activity", activity: next });
};

export const chatHistory = (id) => ({ items: load(id), running: isAgentRunning(id), activity: activities.get(id) || null });

// ── describing Claude's steps in plain words ──────────────────────────────────────────────────────────────────
// The kits name their tools differently; these patterns cover the names they share. Anything else shows the
// description Claude gives for the command.
const KIT_TOOLS = [
  // Reverse Engineer Any Style (the Style Lab's tools)
  [/tools\/lab\.mjs\s+stage\b/, "Updating the steps"],
  [/tools\/lab\.mjs\s+status\b|tools\/lab\.mjs\s+list\b/, "Checking where the project stands"],
  [/tools\/(lab\.mjs\s+sheets|measure\.mjs\s+sheets)\b/, "Making overview sheets of your videos"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)picture\b/, "Measuring the picture: frame, colours, finish"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)motion\b/, "Measuring how much moves"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)sound\b/, "Taking the sound apart and measuring it"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)voice\b/, "Measuring the voice"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)script\b/, "Writing down the words and their timing"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)ranges\b/, "Working out the numbers to match"],
  [/tools\/(lab\.mjs\s+measure\s+\S+\s+|measure\.mjs\s+)all\b/, "Measuring your videos"],
  [/tools\/(lab\.mjs|measure\.mjs)\s+match\b/, "Scoring it against your videos"],
  [/tools\/measure\.mjs\s+(strip|frame)\b/, "Taking frames from your videos"],
  [/tools\/lab\.mjs\s+style\b|tools\/scaffold\.mjs/, "Starting your new style's kit"],
  [/tools\/assets\.mjs\s+sfx-/, "Finding sound effects that match"],
  [/tools\/assets\.mjs\s+photos-/, "Searching for licensed photographs"],
  [/tools\/assets\.mjs\s+(map|halftone|timing)\b/, "Preparing material for the new style"],
  [/tools\/lab\.mjs\s+package\b|\bpack\.mjs\b/, "Packing the style into one file"],
  [/tools\/style-check\.mjs/, "Running the style's acceptance check"],
  [/tools\/(stills|snapshot|frames|review-frames|sheet)\b/, "Making stills"],
  [/tools\/render\.mjs[^\n]*--draft/, "Rendering a quick draft"],
  [/tools\/(render|finish|patch-render)\b/, "Rendering"],
  [/tools\/(voice|place-voice|time-voice|transcribe|vo-words|words|tighten-voice)\b/, "Fitting it to your voice-over"],
  [/tools\/assets\.mjs/, "Building the map and photographs"],
  [/tools\/find-photos\.mjs/, "Searching for archive photographs"],
  [/tools\/timing\.mjs/, "Estimating the timing of every word"],
  [/tools\/new-(film|video|graphic)\b/, "Creating a new one"],
  [/tools\/credits\.mjs/, "Writing the credits"],
  [/tools\/(qc|qa|check|review|compare)\b/, "Checking the result"],
  [/tools\/(sound|sounds|sfx|audio)\b/, "Building the sound"],
  [/tools\/(cast|people|faces|set)\b/, "Building the characters and sets"],
  [/tools\/doctor\.mjs/, "Checking the kit"],
  [/tools\/(setup|prepare|fonts)\b/, "Repairing the kit"],
  [/tools\/build\.mjs/, "Building the preview"],
];

const rel = (p, ws) => {
  const s = String(p || "");
  return s.startsWith(ws) ? s.slice(ws.length).replace(/^[\\/]/, "") : path.basename(s);
};

const describe = (name, input, ws) => {
  switch (name) {
    case "Bash":
    case "PowerShell": {
      // PowerShell is Claude Code's tool for commands on a Windows computer without Git's shell
      const cmd = String(input.command || "");
      const plain = cmd.replace(/\\/g, "/"); // tools\render.mjs there is the same tool as tools/render.mjs
      const known = KIT_TOOLS.find(([re]) => re.test(plain));
      return { title: describeStepMove(plain) || (known ? known[1] : input.description || "Running a command"), detail: cmd.replaceAll(ws, ".").slice(0, 400) };
    }
    case "Read":
      return { title: `Reading ${rel(input.file_path, ws)}` };
    case "Write":
      return { title: `Writing ${rel(input.file_path, ws)}` };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { title: `Editing ${rel(input.file_path || input.notebook_path, ws)}` };
    case "Glob":
    case "Grep":
      return { title: "Looking through the film's files", detail: input.pattern || "" };
    case "WebSearch":
      return { title: `Searching the web: ${input.query || ""}` };
    case "WebFetch": {
      let host = "";
      try {
        host = new URL(input.url).hostname;
      } catch {}
      return { title: `Reading ${host || "a web page"}` };
    }
    case "Skill":
      return { title: `Using the ${input.skill || input.command || "kit"} skill` };
    case "ToolSearch":
      return { title: "Finding the right tool", detail: input.query || "" };
    case "Task":
    case "Agent":
      return { title: `Helper: ${input.description || "working on a part"}` };
    default: {
      const c = describeConnectorTool(name);
      return { title: c ? `${c.label}: ${c.action}` : name.replaceAll("_", " ") };
    }
  }
};

const HELPER = /^(Agent|Task)$/; // the tool that starts a helper (a subagent)
/** How many helpers the person's approval still covers for this project's video. */
const helpersLeft = (project) => Math.max(0, (project?.helpers?.allowed || 0) - (project?.helpers?.used || 0));
const PICTURE = /\.(?:jpe?g|png|webp|gif)$/i;
const asMedia = (p) => ({ type: p.endsWith(".mp4") ? "video" : "image", path: p, name: path.basename(p) });

/**
 * Pictures and videos named in a step's output (or, with `loose`, in the AI's own message, where paths are often
 * written from the workspace folder), so the chat can show them: the person sees the frames the AI looked at.
 */
const findMedia = (text, ws, { loose = false } = {}) => {
  if (!text) return [];
  const found = new Set();
  text = asNative(text, ws); // on Windows the AI may write the folder as C:/…, /c/… or in lower case
  if (text.includes(ws)) {
    const esc = ws.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const m of text.matchAll(new RegExp(`${esc}[^\\n"'\`]*?\\.(?:jpg|jpeg|png|mp4)`, "gi"))) found.add(path.normalize(m[0]));
    // "✓ 9 still(s) of Starter in <folder>" → that folder's contact sheet
    for (const m of text.matchAll(new RegExp(`(${esc}[^\\n"'\`]*?[\\\\/]stills[\\\\/][^\\n"'\`\\s]+)`, "g"))) {
      const named = m[1].replace(/[.,)]+$/, "");
      const sheet = path.join(PICTURE.test(named) ? path.dirname(named) : named, "sheet.jpg");
      if (fs.existsSync(sheet)) found.add(sheet);
    }
  }
  if (loose) {
    for (const m of text.matchAll(/(?:^|[\s`("'])((?:[\w.@-]+\/)+[\w.@-]+\.(?:jpe?g|png|mp4))(?=$|[\s`)"',.:;])/gim)) {
      const p = path.join(ws, m[1]);
      if (isInside(p, ws) && fs.existsSync(p)) found.add(p);
    }
  }
  const list = [...found].filter((p) => fs.existsSync(p));
  const sheets = list.filter((p) => path.basename(p) === "sheet.jpg");
  const sheetFolders = new Set(sheets.map((p) => path.dirname(p)));
  const videos = list.filter((p) => p.endsWith(".mp4"));
  // single stills are shown too, unless their folder's contact sheet (which holds them all) already is
  const others = list.filter((p) => !sheets.includes(p) && !videos.includes(p) && !sheetFolders.has(path.dirname(p)));
  return [...sheets, ...videos, ...others].slice(0, 4).map(asMedia);
};

/** The AI's message with the pictures it names taken out as pictures: a line that is only a file's path is dropped. */
const mediaInText = (text, ws) => {
  const media = findMedia(text, ws, { loose: true });
  let out = String(text || "");
  for (const m of media) {
    for (const form of [m.path, path.relative(ws, m.path).split(path.sep).join("/")]) {
      const esc = form.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      out = out.replace(new RegExp(`^[ \\t]*(?:[-*][ \\t]+)?\`?${esc}\`?[ \\t]*\\n?`, "m"), "");
    }
  }
  return { text: media.length ? out.replace(/\n{3,}/g, "\n\n").trimEnd() : text, media };
};

/**
 * How the AI works with the person: the same for every style. The kits were written for Claude Code on its own,
 * where the person wants a finished file; in the app there is a live preview and Export buttons, and the person
 * decides at each step. So the app's order of work outranks the kit's own where they differ.
 */
const workingOrder = (paths) => {
  const noun = paths.style?.noun || "film";
  const made = paths.style?.materials || {};
  const style = paths.style?.name || "this style";
  return [
    `How you work with the person in this app. This is the app's way for every style. Where the kit's own instructions differ (its order of steps, what it shows first, when it renders), this wins.`,
    `These steps are for a new ${noun}. For a change to one that exists, make the change, check it in stills and show it.`,
    "1. Ideas, when they ask for ideas: give a few short ones and stop there.",
    `2. The plan and the script, in one message, before you build anything. Once the topic is settled, write what will be on screen, and the script itself: every word that will be spoken or shown, in order, as plain text they can read and correct. A plan without the script is not enough. Do this also where the kit's own steps would skip it.`,
    "3. End that message with what is still open, as a short numbered list, with nothing after it:",
    "   - Whether they want any changes to the script.",
    `   - The voice, when this ${noun} would have one: a connector that is switched on makes it (name the connector), or they record it themselves and send the file in the chat, or no voice.`,
    ...(made.pictures ? [`   - The pictures: say in one line that this style uses pictures, then ask where they come from. They send them in the chat, or a connector that is switched on makes them (name it), or the kit's own way (say which: drawn in code, or found by you).`] : []),
    "   Leave out a question they have already answered: in their message, earlier in this conversation, or in Memory. Never answer one of these for them to save time. If they say “go ahead” while one is still open, ask it once more in one line and wait: do not choose the free or the quiet option on their behalf.",
    "4. When they tell you how they work (“I record my own voice”, “make the pictures with my connector”), offer to remember it with a Memory card, so they are not asked next time. One card may hold both answers.",
    "5. Build only when they have agreed to the script. Check your work in stills (see below).",
    `6. Do not render. A render makes a video file and is the last step; the live preview beside the chat already plays the ${noun} with its sound. Never render or export (a draft, a preview file or the final) unless the person asks for a video file in this conversation, also where the kit's steps say to render when you finish. When the build is done, show the contact sheet, say it is ready to watch in the preview, and ask whether they want changes or the video rendered. They can also press Export themselves.`,
    // helpers (subagents): alone by default; proposed for a big job only, with its price said out loud; on only after a yes
    "Helpers (subagents: the Agent or Task tool; with Codex, its helper agents). You work alone. In this app helpers are switched off until the person approves them, also where the kit's steps tell you to use parallel agents: do those steps yourself, one after the other.",
    "Think of helpers only for a big job: a long video, about ten minutes or more, or work you judge would take many hours alone and that 2 to 4 helpers working side by side would bring down to a few hours. For anything smaller, never mention them.",
    "For such a job, ask before you build, in a message of its own once the script is agreed. Say how many helpers you would use (2 to 4) and what each would make. Give the benefit: about how much sooner the video is done. Give the downsides: each helper is another AI at work, so the person's plan limit is used several times faster; helpers do not see this conversation, so their parts need more checking to fit together; and while helpers work, the chat shows less of what is happening. End that message with exactly this block, with nothing after it:",
    "```helpers",
    `{"count": <2 to 4>, "what": "<what the helpers would make, under 14 words>", "saves": "<the time saved, e.g. about 3 hours instead of 8>"}`,
    "```",
    "The app shows it as a card with two buttons, Use helpers and Work alone. Helpers work only after the person presses Use helpers, and only that many. If they press Work alone, say no, or write something else, build it alone and do not ask again for this video. If they say something lasting about helpers (“never use helpers”), offer a Memory rule.",
    ...(made.pictures || made.voice ? [`What ${style} is made from.${made.pictures ? ` Pictures: ${made.pictures}` : " Pictures: everything is drawn in code, so do not ask about pictures."}${made.voice ? ` Voice: ${made.voice}` : ""}`] : []),
  ];
};

const studioPrompt = (project, paths, engine = "claude") => {
  const noun = paths.style?.noun || "film";
  const info = paths.info || {};
  const inbox = path.relative(paths.workspace, paths.inbox).split(path.sep).join("/") || "inbox";
  const kind = (paths.style?.kinds || []).find((k) => k.id === (info.kind || project.kind));
  const size = info.width && info.height ? `${info.width} × ${info.height}` : kind?.width && kind?.height ? `${kind.width} × ${kind.height}` : "";
  const format = size ? `${kind?.label ? `“${kind.label}”, ` : ""}${size}` : "";
  return [
    `You are working inside KovStudio, a desktop app for making videos. The person writes to you in the app's chat panel, next to a live preview of their ${noun}. Most of them are not programmers.`,
    `This project is the ${noun} "${project.title}"${info.dir ? `, in ${info.dir}/` : ""} (its name in this kit is "${project.film}"). Work on this ${noun} unless they ask for something else.`,
    // the size was chosen at New project: the AI does not ask for the format again
    ...(format ? [`The ${noun} already exists in the kit as ${format}. The person chose that when they made the project: do not ask which format or shape they want, and do not make a second ${noun} for this request.`] : []),
    "The app has already installed and checked this kit, so skip setup questions. Follow CLAUDE.md and the skills in this folder for how a video is built in this style; the app's way of working with the person, below, comes first.",
    // the thumbnail is the app's to draw, but what it says is the person's: this is where their words reach it
    "The app makes the thumbnail itself, from the project panel: it takes this film's liveliest still, its own accent colour and the words, at 1280×720 or 1080×1920. You do not draw it. When the person tells you what they want on it — the words, where the words go, a word to pick out in colour, which moment of the film to use — write it beside the film as thumbnail.json: {\"title\": \"...\", \"kicker\": \"...\", \"place\": \"auto|left|right|top|bottom\", \"emphasis\": \"one word\", \"accent\": \"#rrggbb\", \"from\": \"a path to a picture\"}. The app reads that file, so only say what they asked for and leave the rest out. Then tell them to press Make it in the project panel. A thumbnail is read at the size of a thumb: four or five words at most.",
    // a kit's own documents may name some other studio: whatever they call it, the app around this chat is this one
    "The app you are running in is KovStudio. Where a kit's own documents name a different app, follow those instructions as written, but when the person asks what app this is, it is KovStudio.",
    ...kitNotes(paths.style),
    // the kits were written for Claude Code; Codex is told where its instructions and skills are
    ...(engine === "codex"
      ? ["This kit's instructions were written for an AI coding agent called Claude. They are yours now: read CLAUDE.md in this folder before anything else and follow it as your own instructions. Where a document says “Claude”, it means you. The kit's skills are in .claude/skills/<name>/SKILL.md (also offered to you as skills): open the one a task calls for and follow it."]
      : []),
    ...workingOrder(paths),
    "The app shows the live preview and has its own Export buttons. Do not start a preview server or a studio, and do not open a browser or a video player. Do not run tools/studio.mjs: that is the app's own bridge to this kit.",
    `Files the person attaches are copied into ${inbox}/ and arrive as paths in their message.${info.voicePath ? ` A voice-over recording is put in place with the kit's own voice tool (the kit keeps this ${noun}'s narration at ${info.voicePath}).` : ""}`,
    "A part of the timeline the person picked arrives in their message as “Parts of the timeline I mean”, with its start and end in seconds. Their request is about that part: change that stretch, leave the rest as it is, and check stills from inside it.",
    "When you make stills, print the file's full path on its own line: the app shows that picture in the chat. Keep every picture and video you make inside this folder (use the kit's own stills and render tools, which do), never in a temporary folder: the app can only show files from here.",
    // a style whose kit can measure a finished picture against its own bar (style.json → "check"): the AI runs it before it calls a video ready
    ...(paths.style?.check && info.dir
      ? [`This style has its own check of the finished picture and motion: ${String(paths.style.check).replaceAll("{film}", info.dir)} (it needs no render). Run it before you tell the person the ${noun} is ready to watch, and again after every change that shows. Fix what it names first, then run it again. Your message that the ${noun} is ready gives the check's result line; if a check still fails for a good reason, name it and the reason in one line. Never call a ${noun} ready that has not passed this check or that you have not looked at.`]
      : []),
    "Look at your own work, every time: you cannot judge a video you have not seen. After you build or change anything that shows, make stills with this kit's own stills tool at the moments you touched, open those picture files and look at them yourself, fix what is wrong (text cut off or overlapping, things in the wrong place, empty or broken frames, wrong colours), and look again. Before you say a video is finished, look at a contact sheet of the whole of it. Never report something as done that you have not looked at. Print the sheet's path, so the person sees the same frames you checked.",
    "A picture the person sends with a message (a frame they captured from the preview, or one of their own) is for you to look at: open the file before you answer.",
    "When they have asked for a render: it shows in the chat as a small card (Play, Show in folder) and in the Renders list. Do not paste its path or explain where to find the file: say in one line that the draft or the final is ready.",
    "Never ask the person to type commands in a terminal. If a tool is missing, name it and tell them to open the system check on the app's Home page.",
    "Write to the person in short, plain sentences. Say what you are about to do before a long step. Ask one question at a time, except the short list that ends a plan.",
    changingNotes(project, paths, engine),
  ].join("\n");
};

// The part of the app's note that changes most often: the person's Memory and the connectors they switched on.
// Claude Code keeps a conversation's instructions as they were when it began (until it next compacts), so when
// any of the app's note changes later (Memory, a connector, or a newer version of the app with a better note),
// the whole note is sent along with the person's next message (see sendMessage).
function changingNotes(project, paths, engine = "claude") {
  const noun = paths.style?.noun || "film";
  const inbox = path.relative(paths.workspace, paths.inbox).split(path.sep).join("/") || "inbox";
  // connectors and their cost approval are built on Claude Code; with Codex they are left out for now
  const connectors = engine === "codex" ? ["Connectors (MCP tools for pictures, voices, research): not available with this engine in this app yet. Do not use any MCP tool. If one would clearly help, tell the person that connectors work when the app's engine is Claude."] : connectorNotes(inbox);
  return [...memoryNotes(project, noun), ...connectors, ...autonomyNotes(project.id)].join("\n");
}
const markOf = (text) => createHash("sha1").update(text).digest("hex").slice(0, 16);
const IMAGE = /\.(png|jpe?g|webp|gif|avif|heic|bmp|tiff?)$/i;

/** While Claude is still writing, a card (a cost to approve, a rule to keep, helpers to allow) is never shown half-written. */
const hideCards = (text) => String(text || "").replace(/```(?:approval|remember|helpers)[\s\S]*$/, "").trimEnd();

/** Take the AI's question about helpers out of its message. Returns { text, card } (card is null when there is none). */
const takeHelpersCard = (text) => {
  const m = String(text || "").match(/```helpers\s*\n([\s\S]*?)\n```/);
  if (!m) return { text, card: null };
  let card = null;
  try {
    const j = JSON.parse(m[1]);
    card = { count: Math.max(2, Math.min(4, Math.round(Number(j.count)) || 2)), what: String(j.what || "").slice(0, 160), saves: String(j.saves || "").slice(0, 80) };
  } catch {}
  return { text: String(text).replace(m[0], "").trimEnd(), card };
};

const recordUsage = (projectId, done, engine) => {
  if (!done.usage && done.cost == null) return;
  const u = done.usage || {};
  store.update(
    "usage",
    (list = []) => [...list.slice(-1500), { at: Date.now(), projectId, engine, cost: done.cost ?? null, input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, ms: done.durationMs || 0 }],
    [],
  );
};

// ── the plan's limit ─────────────────────────────────────────────────────────────────────────────────────────
// Claude Code says how much of the plan is used in "windows" (the 5-hour one, the weekly one, …), each with a
// share from 0 to 1 and the time it starts again. One message may carry one window only, so they are kept by name.
const WINDOW_NAMES = { five_hour: "5-hour", seven_day: "weekly", seven_day_opus: "weekly Opus", seven_day_sonnet: "weekly Sonnet" };
const windowsIn = (info = {}, at) => {
  const out = {};
  for (const [name, w] of Object.entries(info.unifiedWindows || {})) if (typeof w?.utilization === "number") out[name] = { utilization: w.utilization, resetsAt: w.resetsAt || null, at };
  if (typeof info.utilization === "number") out[info.rateLimitType || "plan"] = { utilization: info.utilization, resetsAt: info.resetsAt || null, at };
  return out;
};
const rememberLimit = (info = {}) => {
  const at = Date.now();
  const old = store.get("claudeLimit", null);
  store.set("claudeLimit", { status: info.status || null, type: info.rateLimitType || null, windows: { ...(old?.windows || windowsIn(old || {}, old?.at || at)), ...windowsIn(info, at) }, at });
};
/** The plan's limit as last reported: { at, status, windows: [{ name, label, utilization, resetsAt (ms), at }] }, most used first. */
export const planLimit = () => {
  const saved = store.get("claudeLimit", null);
  if (!saved) return null;
  const now = Date.now();
  const windows = Object.entries(saved.windows || windowsIn(saved, saved.at)) // the second form is how older versions kept it
    .filter(([, w]) => typeof w?.utilization === "number" && !(w.resetsAt && w.resetsAt * 1000 < now)) // a window that has started again says nothing
    .map(([name, w]) => ({ name, label: WINDOW_NAMES[name] || name.replace(/_/g, " "), utilization: w.utilization, resetsAt: w.resetsAt ? w.resetsAt * 1000 : null, at: w.at || saved.at }))
    .sort((a, b) => b.utilization - a.utilization);
  return { at: saved.at, status: saved.status || null, windows };
};

export const usageSummary = (days, engine = engineId()) => {
  const since = days ? Date.now() - days * 24 * 3600 * 1000 : 0;
  const rows = store.get("usage", []).filter((r) => r.at >= since && (r.engine || "claude") === engine);
  const sum = (f) => rows.reduce((a, r) => a + (f(r) || 0), 0);
  const ms = sum((r) => r.ms);
  return {
    engine,
    requests: rows.length,
    cost: sum((r) => r.cost),
    input: sum((r) => r.input + r.cacheRead + r.cacheWrite), // everything the AI read: your message, the kit's notes, the conversation so far
    reread: sum((r) => r.cacheRead), // the part of that which was read again from a cache (counts for much less)
    output: sum((r) => r.output), // what it wrote
    seconds: Math.round(ms / 1000),
    minutes: Math.round(ms / 60000),
    limit: engine === "claude" ? planLimit() : null,
  };
};

// What the person sent, as the text the AI gets: their words, the parts of the timeline they picked, and the
// files they attached (copied into the workspace first, so the AI may read them).
const compose = (paths, { text, files = [], parts = [] }, lab = false) => {
  // attachments are copied into the workspace so Claude may read them
  const attached = [];
  for (const src of files) {
    try {
      const dest = path.join(ensureDir(paths.inbox), path.basename(src));
      if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
      attached.push({ name: path.basename(src), path: dest });
    } catch (err) {
      log(`chat: could not attach a file (${err.code || err.message})`);
    }
  }
  // parts of the timeline the person picked there (with the cut tool): the AI is told the exact stretch
  const picked = (Array.isArray(parts) ? parts : [])
    .map((p) => ({ start: Number(p?.start), end: Number(p?.end), track: String(p?.track || "Picture").replace(/[^\p{L}\p{N} _-]/gu, "").slice(0, 40) || "Picture", kind: String(p?.kind || "").slice(0, 20) }))
    .filter((p) => Number.isFinite(p.start) && Number.isFinite(p.end) && p.start >= 0 && p.end > p.start && p.end < 36000)
    .slice(0, 8);
  const about = picked.length ? `\n\nParts of the timeline I mean:\n${picked.map((p) => `- from ${p.start.toFixed(2)} s to ${p.end.toFixed(2)} s (${(p.end - p.start).toFixed(2)} s long), on the ${p.track} track`).join("\n")}` : "";
  const body = String(text || "").trim();
  const pictures = attached.filter((a) => IMAGE.test(a.name));
  const prompt = attached.length
    ? `${body}${about}\n\nAttached files:\n${attached.map((a) => `- ${a.path}`).join("\n")}${pictures.length ? `\n\n${pictures.length === 1 ? "The picture is" : "The pictures are"} from the person: look at ${pictures.length === 1 ? "it" : "them"} (open the file)${lab ? "." : `, and use ${pictures.length === 1 ? "it" : "them"} in the video where the request calls for it, through this kit's own way of bringing pictures in.`}` : ""}`
    : `${body}${about}`;
  return { body, attached, picked, prompt };
};

// Messages sent while the AI works (measured: Claude Code takes them in mid-request, see claude.js).
//   unread   went down the engine's open line and waits to be read there
//   later    could not go down the line (Codex reads its request once; a line already closed): sent as a request
//            of their own the moment this one ends
// Both hold { item, prompt }: the message as the chat shows it, and the text for the AI.
const unreadOf = new Map(); // project id → Map(item id → { item, prompt })
const laterOf = new Map(); // project id → [{ item, prompt }]
const sayWhileWorking = (projectId, paths, input, lab) => {
  let m;
  try {
    m = compose(paths, input, lab);
  } catch (err) {
    // said without touching the "working" state: the AI is still at work
    emit({ projectId, op: "toast", error: `That message could not be sent: ${String(err.message || err)}` });
    return { ok: false };
  }
  const item = add(projectId, { kind: "user", text: m.body, files: m.attached, ...(m.picked.length ? { parts: m.picked } : null), pending: true, later: true });
  const entry = { item, prompt: m.prompt };
  if (tellAgent(projectId, m.prompt, item.id)) {
    patch(projectId, item, { later: false }); // it is on the engine's line: read at its next step
    if (!unreadOf.has(projectId)) unreadOf.set(projectId, new Map());
    unreadOf.get(projectId).set(item.id, entry);
    log("chat: a message sent while the AI works went down the open line");
  } else {
    if (!laterOf.has(projectId)) laterOf.set(projectId, []);
    laterOf.get(projectId).push(entry);
    log("chat: a message sent while the AI works waits for this request to end");
  }
  return { ok: true, waiting: true, itemId: item.id };
};

const stopAsked = new Map(); // project id → when its person pressed Stop while a request was in hand
const stopByPerson = new Set(); // project ids whose person pressed Stop itself in the request in hand (not Send now): nothing is sent behind a Stop
/**
 * Send the member's message to the AI and stream what happens into the chat.
 * While a request is in hand in that project (engines.js: from the moment it is taken on to its last line), a
 * further message goes to the AI as it works (sayWhileWorking) and this call comes back at once. Messages the
 * request never read become the next request, by themselves, unless the person pressed Stop.
 */
export const sendMessage = async (input) => {
  const { projectId } = input;
  const project = subjectOf(projectId);
  if (!project) throw new Error("This project no longer exists.");
  if (isAgentRunning(projectId)) return sayWhileWorking(projectId, project.lab ? labPaths(project) : projectPaths(project), input, !!project.lab);
  takeOn(projectId);
  let next = input;
  try {
    for (;;) {
      stopAsked.delete(projectId); // a Stop belongs to the request it was pressed in
      stopByPerson.delete(projectId);
      const r = await runRequest(next);
      if (!r.left?.length) return { ok: r.ok, stopped: r.stopped };
      next = { projectId, resend: r.left };
    }
  } finally {
    letGo(projectId);
    stopAsked.delete(projectId);
    stopByPerson.delete(projectId);
    // only when a request ended in an error of the app's own: messages that still wait are marked, not lost
    const stuck = [...(unreadOf.get(projectId)?.values() || []), ...(laterOf.get(projectId) || []), ...(next.resend || []).filter((r) => r.item.pending)];
    unreadOf.delete(projectId);
    laterOf.delete(projectId);
    for (const r of stuck) patch(projectId, r.item, { pending: false, later: false, missed: true });
  }
};

/** One request, from the message to the end of the AI's work. Answers { ok, stopped, left }: `left` are messages sent meanwhile that it never read. */
const runRequest = async ({ projectId, text, files = [], parts = [], resend = null }) => {
  const project = subjectOf(projectId);
  if (!project) throw new Error("This project no longer exists.");
  // each engine keeps its own conversation: Claude's session and Codex's thread are not interchangeable
  const engine = engineId();
  const SESSION = engine === "codex" ? "codexThread" : "sessionId";
  const MARK = engine === "codex" ? "codexNotesMark" : "notesMark";
  // the person's message is in the chat before anything else happens, so that one sent a moment later appears
  // below it (what was attached and which parts were picked are filled in once they are known)
  const said = resend ? null : add(projectId, { kind: "user", text: String(text || "").trim(), files: [] });
  if (!project.lab) await refreshProject(projectId); // where this film lives in its kit, and where attached files go
  const paths = project.lab ? labPaths(project) : projectPaths(project);
  const ws = paths.workspace;

  // `resend`: messages the person sent while the last request was at work and that it never read. They are in
  // the chat already; here they become a request of their own.
  const m = resend ? null : compose(paths, { text, files, parts }, !!project.lab);
  const attached = m ? m.attached : resend.flatMap((r) => r.item.files || []);
  const picked = m ? m.picked : [];
  const body = m ? m.body : "";
  let prompt = m ? m.prompt : resend.map((r) => r.prompt).join("\n\n");
  // a conversation that is already going on gets the app's note again when anything in it has changed: the
  // person's Memory, a connector switched on or off, or a newer app whose note says more
  const appNote = project.lab ? [...labNote(project, engine), ...memoryNotes(project, "style"), ...labConnectorNotes(paths.inbox, engine)].join("\n") : studioPrompt(project, paths, engine);
  const notesMark = markOf(appNote);
  if (project[SESSION] && project[MARK] !== notesMark)
    prompt = `<studio-update>\nA note from the app, not from the person. The app's instructions for this conversation have changed. From now on the text below replaces every earlier note from the app, the one you were started with included:\n\n${appNote}\n</studio-update>\n\n${prompt}`;
  // a cost card the person did not approve is no longer on offer once they say something else. Not so for a
  // message they sent while the last request worked: it was written before the card was there to be seen
  if (!resend) for (const it of load(projectId)) if ((it.kind === "approval" || it.kind === "helpers") && it.status === "pending") patch(projectId, it, { status: "expired" });
  if (!resend && (attached.length || picked.length || said.text !== body)) patch(projectId, said, { text: body, files: attached, ...(picked.length ? { parts: picked } : null) });
  activities.set(projectId, { phase: "starting", name: "", thought: "", since: Date.now(), engine: engineInfo(engine).name });
  emit({ projectId, op: "status", running: true, activity: activities.get(projectId) });
  if (!store.get("firstRequestAt")) store.set("firstRequestAt", Date.now());

  let current = null; // the assistant paragraph being streamed
  let written = ""; // everything Claude has written in that paragraph so far (a cost card is never shown half-written)
  let pending = "";
  let flushTimer = null;
  let cards = 0;
  const steps = new Map(); // tool_use id → step item
  const looked = new Map(); // tool_use id → the picture that step opened to look at
  const shown = new Set(); // pictures already on a step of this request: the same sheet is not shown again when it is opened
  let plan = null;
  // A connector that cannot be used in this request. The chat says so once, and only after the AI has actually
  // tried it and the call came back as "no such tool". Nothing is said from what Claude Code lists when a request
  // starts: that list can still be filling, or name a connector as failed that the request never needs (seen on
  // Windows, 3 December 2026: the chat said Higgsfield had not loaded, and the AI then used it). What the list said
  // is kept, so that the message can say "signed out" when that was the reason. When the AI looks for a
  // connector's tools and finds none, it says so itself and asks the person to look at Connectors (connectors.js).
  let toldMissing = false;
  const unsure = new Map(); // prefix → connector and why: switched on, but not listed as connected when the request started
  const tellMissing = (list, why) => {
    if (toldMissing || !list.length) return;
    toldMissing = true;
    const names = list.map((c) => c.label).join(", ");
    const it = list.length > 1 ? "them" : "it";
    const text =
      why === "sign-in"
        ? `${names} is signed out in your Claude account: the AI tried to use ${it} and could not. Sign in to ${it} again where you connected ${it} to Claude (the Connectors page shows how ${it === "it" ? "it stands" : "they stand"}), then send your message again.`
        : `${names} did not load for this request: the AI tried to use ${it} and could not reach ${it}. Open Connectors and see whether ${it === "it" ? "it is" : "they are"} shown as connected there, then send your message again.`;
    add(projectId, { kind: "notice", tone: "warn", text });
    log(`chat: ${names} cannot be used in this request (${why})`);
  };
  let helperStarts = 0; // helpers the AI started in this request (counted against what the person approved)
  const inBackground = new Set(); // helpers' steps that go on after the step itself answered "started"
  let compacting = null; // the chat's card while Claude Code compacts the conversation
  const flush = () => {
    flushTimer = null;
    if (current && pending) {
      written += pending;
      pending = "";
      patch(projectId, current, { text: hideCards(written) });
    }
  };
  const closeText = (finalText) => {
    clearTimeout(flushTimer);
    flushTimer = null;
    const full = finalText ?? written + pending;
    const cost = takeCostCard(full);
    const helpersAsked = takeHelpersCard(cost.text);
    const offered = takeRuleCard(helpersAsked.text);
    const shown = offered.text;
    const card = cost.card;
    // pictures the AI names in its message (the stills it checked) are shown under the message
    const said = mediaInText(shown, ws);
    if (current) {
      if (said.text.trim() || said.media.length) patch(projectId, current, { text: said.text, media: said.media, streaming: false });
      else patch(projectId, current, { text: "", streaming: false, hidden: true });
    } else if (said.text.trim() || said.media.length) add(projectId, { kind: "assistant", text: said.text, media: said.media });
    if (said.media.length) emit({ projectId, op: "files" });
    if (card) {
      cards++;
      add(projectId, { kind: "approval", ...card, status: knownConnector(card.connector) ? "pending" : "off" });
    }
    if (helpersAsked.card) add(projectId, { kind: "helpers", ...helpersAsked.card, status: "pending" });
    if (offered.rule) add(projectId, { kind: "rule", ...offered.rule, status: "pending" });
    current = null;
    written = "";
    pending = "";
  };

  let thought = "";
  let thoughtTimer = null;
  const onEvent = (e) => {
    // the engine has read a message the person sent while it worked: the note under that message goes
    if (e.type === "taken") {
      const read = unreadOf.get(projectId)?.get(e.id);
      if (read) {
        unreadOf.get(projectId).delete(e.id);
        patch(projectId, read.item, { pending: false });
      }
      return;
    }
    if (e.type === "init") {
      if (e.sessionId) updateSubject(projectId, { [SESSION]: e.sessionId, model: e.model || null });
      // Claude Code fetches the connectors of the person's Claude account when a request starts. Sometimes the
      // answer comes after the request has begun, and sometimes not at all (a slow connection). Whatever is not
      // listed as connected is only remembered here: the chat speaks when a call to it fails (tool_result below).
      if (Array.isArray(e.connectors) && !project.lab) {
        const state = new Map(e.connectors.map((c) => [c.name, c.status]));
        const waiting = enabledConnectors().filter((c) => state.get(c.name) !== "connected");
        for (const c of waiting) unsure.set(c.prefix, { ...c, why: state.get(c.name) === "needs-auth" ? "sign-in" : state.get(c.name) || "not listed" });
        if (waiting.length) log(`chat: not connected when this request started: ${waiting.map((c) => `${c.label} (${unsure.get(c.prefix).why})`).join(", ")}; Claude Code listed ${e.connectors.length} connector(s)`);
      }
      return;
    }
    if (e.type === "phase") {
      thought = "";
      return setActivity(projectId, { phase: e.phase, name: e.name || "", thought: "" });
    }
    if (e.type === "thought_delta") {
      thought = (thought + e.text).slice(-400);
      if (!thoughtTimer)
        thoughtTimer = setTimeout(() => {
          thoughtTimer = null;
          if (activities.get(projectId)?.phase === "thinking") setActivity(projectId, { thought });
        }, 250);
      return;
    }
    if (e.type === "text_delta") {
      setActivity(projectId, { phase: "writing", name: "", thought: "" });
      if (!current) current = add(projectId, { kind: "assistant", text: "", streaming: true });
      pending += e.text;
      if (!flushTimer) flushTimer = setTimeout(flush, 60);
      return;
    }
    if (e.type === "text") return closeText(e.text);
    if (e.type === "tool") {
      closeText();
      setActivity(projectId, { phase: e.name === "TodoWrite" ? "thinking" : "running", name: e.name, thought: "" });
      if (e.name === "TodoWrite") {
        const todos = (e.input.todos || []).map((t) => ({ content: t.content, status: t.status }));
        if (plan) patch(projectId, plan, { todos });
        else plan = add(projectId, { kind: "plan", todos });
        return;
      }
      if (HELPER.test(e.name)) helperStarts++;
      const d = describe(e.name, e.input, ws);
      const step = add(projectId, { kind: "step", tool: e.name, title: d.title, detail: d.detail || "", status: "running", media: [] });
      steps.set(e.id, step);
      // a picture the AI opens to look at (a still it made) is shown on that step, so the person sees what it saw.
      // Not the ones the person sent themself: those are already in their own message.
      const opened = e.name === "Read" && typeof e.input?.file_path === "string" ? path.resolve(ws, e.input.file_path) : null;
      if (opened && PICTURE.test(opened) && isInside(opened, ws) && !isInside(opened, paths.inbox)) looked.set(e.id, opened);
      return;
    }
    if (e.type === "tool_result") {
      const step = steps.get(e.id);
      if (!step) return;
      setActivity(projectId, { phase: "thinking", name: "", thought: "" }); // Claude reads the result next
      // a connector that was not there when the request started: a call to it settles the question either way
      const late = step.tool.startsWith("mcp__") ? [...unsure.values()].sort((x, y) => y.prefix.length - x.prefix.length).find((c) => step.tool.startsWith(`mcp__${c.prefix}__`)) : null;
      if (late) {
        unsure.delete(late.prefix);
        // only Claude Code's own words for a tool it does not have: a connector's own error ("account not connected") is not that
        if (e.isError && /no such tool available/i.test(e.text)) tellMissing([late], late.why === "sign-in" ? "sign-in" : "no such tool");
        else log(`chat: ${late.label} connected after the request started`);
      }
      // a helper started in the background answers at once that it has started: its step ends when the helper does
      if (HELPER.test(step.tool) && !e.isError && /agent launched|working in the background/i.test(e.text)) {
        inBackground.add(e.id);
        return;
      }
      const seen = looked.get(e.id);
      const media = [...(seen && !e.isError && fs.existsSync(seen) ? [asMedia(seen)] : []), ...findMedia(e.text, ws).filter((m) => m.path !== seen)].filter((m) => !shown.has(m.path)).slice(0, 4);
      for (const m of media) shown.add(m.path);
      patch(projectId, step, { status: e.isError ? "error" : "done", media, output: e.isError ? e.text.slice(0, 600) : "", endedAt: Date.now() });
      if (/^(Write|Edit|MultiEdit)$/.test(step.tool) || media.length) emit({ projectId, op: "files" });
      return;
    }
    if (e.type === "limit") {
      rememberLimit(e.info);
      return;
    }
    // a helper at work: what it is doing shows on its step; a background helper's step ends here
    if (e.type === "helper") {
      const step = steps.get(e.id);
      if (!step || !HELPER.test(step.tool)) return;
      if (e.state === "progress") patch(projectId, step, { progress: [e.steps ? `${e.steps} step${e.steps === 1 ? "" : "s"}` : "", String(e.text || "").replace(/\s+/g, " ")].filter(Boolean).join(" · ").slice(0, 120) });
      else if (e.state === "end" && inBackground.has(e.id) && step.status === "running") {
        const media = findMedia(e.summary, ws).filter((m) => !shown.has(m.path)).slice(0, 4);
        for (const m of media) shown.add(m.path);
        patch(projectId, step, { status: e.ok ? "done" : "error", progress: "", media, output: e.ok ? "" : String(e.summary || "").slice(0, 600), endedAt: Date.now() });
        if (media.length) emit({ projectId, op: "files" });
      }
      return;
    }
    // Claude Code compacts the conversation (it does this by itself when the conversation reaches the compact
    // point): the chat shows it while it happens, and afterwards how much smaller the conversation became
    if (e.type === "compact") {
      if (e.state === "start") {
        closeText();
        setActivity(projectId, { phase: "compacting", name: "", thought: "" });
        compacting = add(projectId, { kind: "compact", status: "running" });
        return;
      }
      const changes = e.state === "done" ? { status: "done", before: e.before ?? null, after: e.after ?? null, ms: e.ms ?? null, endedAt: Date.now() } : { status: "failed", endedAt: Date.now() };
      if (compacting) patch(projectId, compacting, changes);
      else add(projectId, { kind: "compact", ...changes });
      compacting = null;
      setActivity(projectId, { phase: "thinking", name: "", thought: "" }); // Claude carries on from the summary
      return;
    }
  };

  if (stopAsked.has(projectId)) {
    // Stop was pressed while this request was being got ready: it does not start. What it was to carry, and what
    // was sent meanwhile, is marked as not read; an approval given for it ends with it.
    const waiting = [...(resend || []), ...(unreadOf.get(projectId)?.values() || []), ...(laterOf.get(projectId) || [])];
    unreadOf.delete(projectId);
    laterOf.delete(projectId);
    for (const r of waiting) patch(projectId, r.item, { pending: false, later: false, missed: true });
    endGrant(projectId);
    activities.delete(projectId);
    add(projectId, { kind: "notice", tone: "info", text: project.lab ? "Stopped. Everything made so far is saved. Send a message to carry on." : "Stopped. Your film is saved as it is. Send a message to carry on." });
    emit({ projectId, op: "status", running: false });
    return { ok: false, stopped: true, left: [] };
  }
  if (resend) for (const r of resend) patch(projectId, r.item, { pending: false, later: false }); // they are being read now
  const run = runAgent(engine, {
    key: projectId,
    cwd: ws,
    prompt,
    sessionId: project[SESSION] || null,
    appendSystem: appNote,
    // the project's own choice first, then what Settings says, then the engine's own default
    model: project.ai?.[engine]?.model || store.get(engine === "codex" ? "codexModel" : "claudeModel", "") || null,
    effort: project.ai?.[engine]?.effort || store.get(engine === "codex" ? "codexEffort" : "claudeEffort", "") || null,
    images: attached.filter((a) => IMAGE.test(a.name)).map((a) => a.path),
    // in a video the AI works alone unless the person approved helpers for it; in Reverse Engineer helpers are on:
    // every round there is read by an independent reviewer (a helper), and heavy parts may be built side by side
    helpers: project.lab ? true : helpersLeft(project) > 0,
    onEvent,
  });
  // The engine is up from here on (its program is started as runAgent is called). A message the person sent in
  // the moment before, while this request was being got ready, had to wait: it goes down the line now.
  const early = laterOf.get(projectId) || [];
  laterOf.delete(projectId);
  for (const entry of early) {
    if (tellAgent(projectId, entry.prompt, entry.item.id)) {
      if (!unreadOf.has(projectId)) unreadOf.set(projectId, new Map());
      unreadOf.get(projectId).set(entry.item.id, entry);
      patch(projectId, entry.item, { later: false });
    } else {
      if (!laterOf.has(projectId)) laterOf.set(projectId, []);
      laterOf.get(projectId).push(entry);
    }
  }
  const done = await run;

  closeText();
  clearTimeout(thoughtTimer);
  activities.delete(projectId);
  // a connector that was not there at the start and was never called: whether it was needed, only the AI knows
  // (its instructions tell it to say so). The log keeps it for a report.
  if (unsure.size) log(`chat: ${[...unsure.values()].map((c) => c.label).join(", ")} was not connected when the request started and was not called in it`);
  // an approval lasts for one request; a call the app refused is said out loud when Claude did not ask properly
  endGrant(projectId);
  for (const it of load(projectId)) if (it.kind === "approval" && it.status === "approved") patch(projectId, it, { status: "done" });
  const refused = takeBlocked(projectId);
  if (refused.length && !cards) add(projectId, { kind: "notice", tone: "info", text: `Claude tried to use ${[...new Set(refused.map((r) => r.label))].join(", ")} before you approved a cost. The app stopped it, and nothing was spent.` });
  for (const step of steps.values()) if (step.status === "running") patch(projectId, step, { status: done.stopped ? "stopped" : "done" });
  if (compacting) patch(projectId, compacting, { status: done.stopped ? "stopped" : "failed", endedAt: Date.now() });
  if (done.sessionId) updateSubject(projectId, { [SESSION]: done.sessionId, [MARK]: notesMark, requests: (subjectOf(projectId)?.requests || 0) + 1 });
  if (helperStarts && !project.lab) {
    const had = subjectOf(projectId)?.helpers || { allowed: 0, used: 0 };
    updateSubject(projectId, { helpers: { ...had, used: (had.used || 0) + helperStarts } });
  }
  recordUsage(projectId, done, engine);
  // stopped to make room for a message the person wants read now (or sent after pressing Stop): that message is the
  // next request, so there is nothing to announce
  const stoppedAt = stopAsked.get(projectId) ?? null;
  const goesOn = stoppedAt !== null && [...(unreadOf.get(projectId)?.values() || []), ...(laterOf.get(projectId) || [])].some((r) => r.item.at > stoppedAt);
  if (done.stopped && !goesOn) add(projectId, { kind: "notice", tone: "info", text: project.lab ? "Stopped. Everything made so far is saved. Send a message to carry on." : "Stopped. Your film is saved as it is. Send a message to carry on." });
  else if (!done.stopped && !done.ok && done.failure) add(projectId, { kind: "notice", tone: done.failure.code === "limit" ? "warn" : "error", text: done.failure.message, action: ["signed_out", "missing"].includes(done.failure.code) ? "connect_claude" : null });
  if (!project.lab) {
    forgetFilms(project.styleId);
    await refreshProject(projectId).catch(() => {});
    afterRun(projectId);
  }
  // Messages the person sent while this request worked and that it never read: the ones that went down the line
  // unread, in the order they were sent, then the ones that had to wait. When the person stopped the AI, or the
  // request failed, they are not sent on their own account: the chat marks them, and the person decides.
  const left = [...(unreadOf.get(projectId)?.values() || []), ...(laterOf.get(projectId) || [])];
  unreadOf.delete(projectId);
  laterOf.delete(projectId);
  emit({ projectId, op: "files" });
  const stopAt = stopAsked.get(projectId) ?? null;
  if (left.length && done.ok && !done.stopped && stopAt === null) {
    log(`chat: ${left.length} message(s) sent while the AI worked are sent now, as the next request`);
    return { ok: done.ok, stopped: false, left };
  }
  // Stopped: what the person sent AFTER pressing Stop is what they want done next ("no, do this"), so it becomes
  // the next request. What they sent before it goes with the work they stopped.
  const after = stopAt === null ? [] : left.filter((r) => r.item.at > stopAt);
  for (const r of left) if (!after.includes(r)) patch(projectId, r.item, { pending: false, later: false, missed: true });
  if (after.length) return { ok: done.ok, stopped: done.stopped, left: after };
  emit({ projectId, op: "status", running: false });
  return { ok: done.ok, stopped: done.stopped, left: [] };
};

/**
 * Send now: a message that waits while the AI works is not left waiting. The request in hand is stopped, and this
 * message, with any sent after it, becomes the next request at once. (The owner, 7 December 2026: a message sat on
 * "Sent when this request ends" for minutes while the AI's turn was over and only a background job kept it open.)
 */
export const sendNow = (projectId, itemId) => {
  if (!isAgentRunning(projectId)) return false;
  const entry = [...(unreadOf.get(projectId)?.values() || []), ...(laterOf.get(projectId) || [])].find((r) => r.item.id === itemId);
  if (!entry) return false;
  if (stopByPerson.has(projectId)) return false; // the person pressed Stop: it counts for everything in hand, and nothing is sent behind it
  stopAsked.set(projectId, Math.min(stopAsked.get(projectId) ?? Infinity, entry.item.at - 1)); // "stopped just before this message": it and everything after it is what the person wants next
  log("chat: a waiting message is sent now: the request in hand is stopped");
  stopAgent(projectId);
  return true;
};

/** A message that must not wait (the person's answer to a choice the AI put to them): sent, and sent now if a request is still in hand. */
export const sendAtOnce = (input) => {
  const running = isAgentRunning(input.projectId);
  const sent = sendMessage(input);
  // While a request is in hand the answer first goes down the AI's open line, where it is read at its next step and
  // nothing it has running is lost. Only when it is still unread a few seconds later (the line was closed, or the AI
  // is not taking steps: its turn is over and something in the background keeps the request open) is the request
  // stopped, so that the answer becomes the next one. sendNow does nothing for a message that was read meanwhile.
  if (running) sent.then((r) => r?.itemId && setTimeout(() => sendNow(input.projectId, r.itemId), 5000)).catch(() => {});
  return sent;
};

/** The person pressed Stop. It counts for the whole request in hand, also in the moments when the engine's program is not up. */
export const stopMessage = (projectId) => {
  if (isAgentRunning(projectId) && !stopByPerson.has(projectId)) {
    stopAsked.set(projectId, Date.now()); // also after a Send now: a Stop pressed after it takes that message back too
    stopByPerson.add(projectId);
  }
  return stopAgent(projectId);
};

/** The person pressed Approve on a cost card: allow exactly that, for the next request, and tell Claude to go ahead. */
export const approveCost = async ({ projectId, itemId }) => {
  if (isAgentRunning(projectId)) throw new Error("A request is still being worked on. Wait for it to finish, then approve.");
  const item = load(projectId).find((it) => it.id === itemId && it.kind === "approval");
  if (!item || item.status !== "pending") throw new Error("This cost card is no longer on offer. Ask Claude for the cost again.");
  const g = grant(projectId, { connector: item.connector, calls: item.calls });
  if (!g) throw new Error(`${item.connector} is switched off. Switch it on under Connectors first.`);
  patch(projectId, item, { status: "approved", approvedAt: Date.now() });
  sendMessage({ projectId, text: `Approved: ${item.what}, for ${item.cost}, with ${g.label}. Go ahead with exactly that and nothing more.`, files: [] }).catch((err) => {
    endGrant(projectId);
    emit({ projectId, op: "error", error: String(err.message || err) });
  });
  return true;
};

/** The person answered the AI's question about helpers: Use helpers (that many, for this video) or Work alone. */
export const answerHelpers = async ({ projectId, itemId, use }) => {
  if (isAgentRunning(projectId)) throw new Error("A request is still being worked on. Wait for it to finish, then answer.");
  const item = load(projectId).find((it) => it.id === itemId && it.kind === "helpers");
  if (!item || item.status !== "pending") throw new Error("This question is no longer open. Ask for helpers again if you still want them.");
  updateSubject(projectId, { helpers: use ? { allowed: item.count, used: 0, at: Date.now() } : { allowed: 0, used: 0, at: Date.now() } }); // "Work alone" also ends an earlier yes
  patch(projectId, item, { status: use ? "approved" : "declined", answeredAt: Date.now() });
  sendMessage({ projectId, text: use ? `Approved: use up to ${item.count} helpers for this video.` : "Work alone, without helpers.", files: [] }).catch((err) => emit({ projectId, op: "error", error: String(err.message || err) }));
  return true;
};

/** The person pressed Keep rule on a rule Claude offered: it goes into Memory, with the reach they chose. */
export const keepRule = ({ projectId, itemId, scope }) => {
  const project = subjectOf(projectId);
  const item = load(projectId).find((it) => it.id === itemId && it.kind === "rule");
  if (!project || !item || item.status !== "pending") throw new Error("This rule is no longer on offer.");
  const reach = ["all", "style", "project"].includes(scope) ? scope : item.scope;
  const saved = addRule({ text: item.rule, scope: reach, styleId: project.styleId, projectId, source: "claude" });
  patch(projectId, item, { status: "kept", scope: reach, ruleId: saved.id });
  return saved;
};

export const dismissRule = ({ projectId, itemId }) => {
  const item = load(projectId).find((it) => it.id === itemId && it.kind === "rule");
  if (item && item.status === "pending") patch(projectId, item, { status: "dismissed" });
  return true;
};

export const declineCost = ({ projectId, itemId }) => {
  const item = load(projectId).find((it) => it.id === itemId && it.kind === "approval");
  if (item && item.status === "pending") patch(projectId, item, { status: "declined" });
  return true;
};

export const clearChat = (projectId) => {
  chats.set(projectId, []);
  fs.rmSync(file(projectId), { force: true });
  updateSubject(projectId, { sessionId: null, notesMark: null, codexThread: null, codexNotesMark: null });
  emit({ projectId, op: "reset" });
  return true;
};
