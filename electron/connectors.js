// Connectors: the member's own MCP tools (Higgsfield, vidIQ, Fish Audio, …), used inside their videos.
// They belong to the member's Claude Code, not to this app: the app only lists what Claude Code has, lets the
// member switch each one on for their videos, and holds one rule that never bends:
//
//   Nothing that costs the member's credits happens before they have seen the cost and pressed Approve.
//
// How the rule is held: every connector call Claude makes is put to the app first (approver.js). Looking things
// up (prices, balances, lists, searches, results) goes through. Anything else is refused until the member has
// approved a cost card for that connector, and then only as many calls as the card said, in that one request.
import { claudeEnv, findClaude, lastClaudeStatus } from "./claude.js";
import { log } from "./log.js";
import { capture } from "./proc.js";
import { store } from "./store.js";
import { getLab, labVoice } from "./lab.js";
import { mayDoWithoutAsking } from "./kov.js";

/**
 * KovStudio: which handed-over action a connector tool belongs to, read from its name.
 * Only these three can be handed over; anything else that spends credits (a generated video, for instance)
 * always goes through the cost card.
 */
const handedOverAction = (short) => {
  const s = String(short).toLowerCase();
  if (/video|clip|lipsync/.test(s)) return null; // too expensive to ever hand over
  if (/speech|voice|tts|narrat|dub/.test(s)) return "voice.generate";
  if (/music|song|compose|soundtrack/.test(s)) return "music.generate";
  if (/image|picture|photo|render_img|img/.test(s)) return "image.generate";
  return null;
};

// ── which connectors exist, and which are on ──────────────────────────────────────────────────────────────────
/** The name Claude Code gives a connector's tools: mcp__<this>__<tool>. */
const prefixOf = (name) => String(name).replace(/[^a-zA-Z0-9_-]/g, "_");
const labelOf = (name) => String(name).replace(/^claude\.ai\s+/i, "").trim() || String(name);

const enabled = () => store.get("connectors", {}); // name → { prefix, label }
export const enabledConnectors = () => Object.entries(enabled()).map(([name, c]) => ({ name, prefix: c.prefix || prefixOf(name), label: c.label || labelOf(name) }));

let cache = null; // { at, list, partial, seenAt }
let asking = null; // one listing at a time: a second request waits for the first
const STATUS = [
  [/connected/i, "connected"], // also "Connected · tools fetch failed — Request timed out": connected, slow to answer just now
  [/needs? auth/i, "needs_auth"],
  [/pending/i, "pending"],
  [/fail|error|unreachable/i, "failed"],
];

/** One answer of "claude mcp list", read line by line: "<name>: <address or command> - <state>". */
const askClaude = async (bin) => {
  const r = await capture(bin, ["mcp", "list"], { timeout: 90000, exactEnv: claudeEnv() });
  const list = [];
  for (const raw of r.stdout.split("\n")) {
    const line = raw.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trim();
    const a = line.indexOf(": ");
    const b = line.lastIndexOf(" - ");
    if (a < 1 || b <= a) continue;
    const name = line.slice(0, a).trim();
    const target = line.slice(a + 2, b).trim();
    const said = line.slice(b + 3).replace(/^[^A-Za-z]+/, "").trim();
    const status = STATUS.find(([re]) => re.test(said))?.[1] || "unknown";
    let where = target;
    try {
      where = new URL(target).hostname;
    } catch {
      where = "on this computer";
    }
    list.push({ name, label: labelOf(name), prefix: prefixOf(name), origin: /^claude\.ai\s/i.test(name) ? "claude.ai" : "computer", where, status, statusText: said });
  }
  if (r.code !== 0 && !list.length) log(`connectors: "claude mcp list" failed: ${(r.stderr || r.stdout).split("\n").slice(-2).join(" ")}`);
  return list;
};

// Claude Code's list is not steady. The connectors of the member's Claude account (Higgsfield, vidIQ, …) are
// fetched from claude.ai each time, and now and then the answer comes back without them: only the connectors
// installed on this computer, and no error (measured: 2 of 9 listings in a row on a slow connection). So the app
// does not believe a list that has lost them. It asks again, and if they are still missing it keeps showing the
// ones it saw last, marked as not answering, until Claude Code has left them out on several separate checks.
const fromAccount = (list) => list.filter((c) => c.origin === "claude.ai");
const GONE_AFTER = 5; // separate checks without the account's connectors before the app accepts they were removed
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the member's Claude Code has connected. Takes a few seconds: Claude Code checks each one. */
export const listConnectors = async ({ fresh = false } = {}) => {
  const answer = (c) => {
    const on = enabled();
    return { claude: true, connectors: c.list.map((x) => ({ ...x, enabled: !!on[x.name] })), at: c.at, partial: !!c.partial, seenAt: c.seenAt || null };
  };
  // a list that is missing connectors is asked for again soon; a whole one is good for five minutes
  if (cache && !fresh && Date.now() - cache.at < (cache.partial ? 20 * 1000 : 5 * 60 * 1000)) return answer(cache);
  if (asking) return answer(await asking);
  const bin = findClaude();
  if (!bin) return { claude: false, connectors: [], at: Date.now() };
  asking = (async () => {
    const seen = store.get("connectorsSeen", { at: 0, list: [], misses: 0, checks: 0 });
    // the account's connectors the app knows of: the ones Claude Code listed last time; before the first such
    // list, the ones the member has switched on (they were listed when the switch was made)
    let had = fromAccount(seen.list || []);
    if (!seen.at) had = Object.entries(enabled()).filter(([name]) => /^claude\.ai\s/i.test(name)).map(([name, c]) => ({ name, label: c.label || labelOf(name), prefix: c.prefix || prefixOf(name), origin: "claude.ai", where: "" }));
    // in a member's first checks nothing is known yet: someone signed in with a Claude account is asked once more
    const early = (seen.checks || 0) < 3 && lastClaudeStatus()?.method === "claude.ai";
    const lostThem = (list) => !fromAccount(list).length && (had.length > 0 || early);
    let list = await askClaude(bin);
    for (let again = 0; again < (had.length ? 2 : 1) && lostThem(list); again++) {
      log(`connectors: Claude Code listed ${list.length} connector(s) and none from the Claude account${had.length ? ` (it had ${had.length})` : ""}; asking again`);
      await wait(1500);
      list = await askClaude(bin);
    }
    const checks = (seen.checks || 0) + 1;
    let partial = false;
    if (had.length && !fromAccount(list).length && (seen.misses || 0) + 1 < GONE_AFTER) {
      // still without them: show the ones Claude Code had last time, so the member's connectors do not vanish
      store.set("connectorsSeen", { ...seen, misses: (seen.misses || 0) + 1, checks });
      list = [...had.map((c) => ({ ...c, status: "waiting", statusText: "" })), ...list];
      partial = true;
      log(`connectors: still none from the Claude account; showing the ${had.length} seen before`);
    } else {
      store.set("connectorsSeen", { at: Date.now(), list: list.map(({ name, label, prefix, origin, where }) => ({ name, label, prefix, origin, where })), misses: 0, checks });
    }
    cache = { at: Date.now(), list, partial, seenAt: partial ? seen.at || null : null };
    return cache;
  })().finally(() => {
    asking = null;
  });
  return answer(await asking);
};

export const setConnector = (name, on) => {
  const all = { ...enabled() };
  if (on) all[name] = { prefix: prefixOf(name), label: labelOf(name) };
  else delete all[name];
  store.set("connectors", all);
  log(`connectors: ${labelOf(name)} ${on ? "on" : "off"}`);
  return true;
};

/** The connector a tool belongs to (among those the member switched on), or null. */
const connectorOf = (toolName) => {
  const hits = enabledConnectors().filter((c) => toolName.startsWith(`mcp__${c.prefix}__`));
  return hits.sort((a, b) => b.prefix.length - a.prefix.length)[0] || null;
};
const shortName = (toolName, c) => toolName.slice(`mcp__${c.prefix}__`.length);

/** For the chat's step lines: "Higgsfield MCP: generate image". */
export const describeConnectorTool = (toolName) => {
  if (!toolName.startsWith("mcp__")) return null;
  const c = connectorOf(toolName);
  const rest = c ? shortName(toolName, c) : toolName.replace(/^mcp__/, "").split("__").slice(1).join(" ") || toolName.replace(/^mcp__/, "");
  return { label: c?.label || toolName.replace(/^mcp__/, "").split("__")[0].replaceAll("_", " "), action: rest.replaceAll("_", " ").trim() };
};

// ── free or not ───────────────────────────────────────────────────────────────────────────────────────────────
// A tool's name is read word by word; the first word that says what the tool does decides. Words that only look
// things up are free. Everything else, and anything unrecognised, needs the member's approval first.
const LOOKS_UP = new Set([
  "get", "list", "search", "find", "read", "show", "describe", "explore", "estimate", "quote", "balance", "credit", "credits", "cost", "costs", "price", "pricing", "usage", "status", "poll", "wait", "check", "info", "help",
  "whoami", "profile", "stats", "analytics", "preview", "history", "trending", "similar", "categories", "competitors", "outliers", "research", "transcript", "comments", "insights", "score", "display", "select", "fetch",
  "query", "lookup", "view", "watch", "verify", "options", "settings", "presets", "instructions", "config",
]);
const ACTS = new Set([
  "generate", "create", "make", "render", "synthesize", "tts", "clone", "design", "upscale", "edit", "update", "delete", "remove", "publish", "unpublish", "post", "send", "reply", "upload", "import", "save", "write",
  "start", "run", "execute", "exec", "rent", "buy", "purchase", "deploy", "share", "move", "rename", "archive", "unarchive", "cancel", "train", "compose", "separate", "outpaint", "reframe", "attach", "register",
  "participate", "connect", "reconnect", "authorize", "adopt", "rate", "recast", "retake", "perform", "enhance", "build", "copy", "submit", "change", "sync", "stop", "confirm", "add", "set", "invoke",
]);
export const isLookup = (short) => {
  for (const word of String(short).toLowerCase().split(/[^a-z]+/).filter(Boolean)) {
    if (LOOKS_UP.has(word)) return true;
    if (ACTS.has(word)) return false;
  }
  return false;
};

// ── approvals ─────────────────────────────────────────────────────────────────────────────────────────────────
const grants = new Map(); // projectId → { prefixes: Set, left, card }
const blocked = new Map(); // projectId → [{ tool, label }] refused in the current request, for the chat to show

/** The member pressed Approve on a cost card: let that connector spend, this many calls, in the next request only. */
export const grant = (projectId, { connector, calls }) => {
  const c = enabledConnectors().find((x) => x.label.toLowerCase() === String(connector || "").toLowerCase() || x.name.toLowerCase() === String(connector || "").toLowerCase());
  if (!c) return null;
  const n = Math.max(1, Math.min(80, Math.round(Number(calls)) || 20));
  grants.set(projectId, { prefixes: new Set([c.prefix]), left: n + 2, label: c.label }); // two spare calls for a retry
  return { label: c.label, calls: n };
};
export const endGrant = (projectId) => grants.delete(projectId);
export const takeBlocked = (projectId) => {
  const list = blocked.get(projectId) || [];
  blocked.delete(projectId);
  return list;
};
/** Is this the name of a connector the member has switched on? */
export const knownConnector = (name) => enabledConnectors().find((x) => x.label.toLowerCase() === String(name || "").toLowerCase() || x.name.toLowerCase() === String(name || "").toLowerCase()) || null;

const refusedOnce = new Set(); // tools of Claude Code's own that were refused, each written to the log one time

/** The decision for one tool call Claude Code put to the app (see approver.js). */
/**
 * Reverse Engineer Any Style: only the words of the AI's own script may go to a connector. What a call carries is
 * looked through, whatever the tool is called and whether it costs anything: a file given as data, a link, the name
 * of a media file, or a path into the folders that hold the person's videos and what was cut from them.
 * Returns what was found, in words, or "".
 */
const MEDIA_NAME = /\.(mp4|mov|m4v|webm|mkv|avi|gif|png|jpe?g|webp|bmp|tiff?|heic|svg|wav|mp3|m4a|aac|flac|ogg|opus|aiff?)["')\]]?$/i;
export const carriesMedia = (input) => {
  let found = "";
  const look = (v, depth) => {
    if (found || depth > 10) return;
    if (typeof v === "string") {
      const s = v.trim();
      if (/^data:/i.test(s) || (s.length > 3000 && !/\s/.test(s.slice(0, 3000)))) found = "a file given as data";
      else if (/\b(?:https?|ftp|file|s3|gs):\/\//i.test(s)) found = "a link";
      else if (/(^|[\\/])(reference|analysis)[\\/]/i.test(s) || /(^|[\\/])out[\\/]copy([\\/]|$)/i.test(s)) found = "a path into the folders of the reference videos";
      else if (s.length < 1000 && MEDIA_NAME.test(s)) found = "the name of a media file";
    } else if (Array.isArray(v)) for (const x of v) look(x, depth + 1);
    else if (v && typeof v === "object") for (const x of Object.values(v)) look(x, depth + 1);
  };
  look(input, 0);
  return found;
};

export const decideTool = async (projectId, { tool_name, input }) => {
  if (!tool_name.startsWith("mcp__")) {
    // a tool of Claude Code's own that is not on the app's list (claude.js). The log says which: a refused tool
    // for commands stops every video, and nothing else would show it.
    if (!refusedOnce.has(tool_name)) log(`claude: refused the tool ${String(tool_name).slice(0, 60)} (not on the app's list)`);
    refusedOnce.add(tool_name);
    return { behavior: "deny", message: "This tool is not available inside KovStudio. Carry on without it." };
  }
  // Reverse-engineering a style: a connector has one use there, the spoken voice of the style's own montage or demo
  // video, and only when the person pressed "Use my connector" in the app (the AI asks; lab.js → voiceOf: the AI
  // cannot record that press itself). The reference videos stay on this computer: until then, and for everything
  // else, no connector runs there. With their press the usual rule holds (looking up is free, generating needs the
  // cost card approved), and every call is looked through first: only words go out.
  if (getLab(projectId)) {
    if (labVoice(projectId) !== "connector")
      return { behavior: "deny", message: "In Reverse Engineer Any Style a connector is used for one thing only: the voice of your own montage or demo video, and only after the person pressed “Use my connector” on their page. Ask them about the voice first (node tools/lab.mjs ask <project> voice) and end your turn. Do not try a connector again before that." };
    const carried = carriesMedia(input);
    if (carried) {
      log(`connectors: refused ${String(tool_name).slice(0, 60)} in Reverse Engineer (the call carries ${carried})`);
      return { behavior: "deny", message: `Refused: in Reverse Engineer Any Style only the words of your own script go to a connector, and this call carries ${carried}. Nothing of the reference videos may leave this computer: no file, no picture, no sound, no link. Make the call with text only.` };
    }
  }
  const c = connectorOf(tool_name);
  if (!c) {
    const label = describeConnectorTool(tool_name)?.label || "that";
    return { behavior: "deny", message: `The ${label} connector is switched off for this person's videos. Do not try it again. If it would really help, tell them they can switch it on under Connectors in the app.` };
  }
  const short = shortName(tool_name, c);
  if (isLookup(short)) return { behavior: "allow" };
  const g = grants.get(projectId);
  if (g && g.prefixes.has(c.prefix) && g.left > 0) {
    g.left--;
    return { behavior: "allow" };
  }
  // KovStudio: an action the person handed over for this project (Settings → What Claude may do by itself).
  // Their standing decision stands in for the cost card; everything else still goes through it.
  const act = handedOverAction(short);
  if (act && mayDoWithoutAsking(projectId, act)) {
    log(`connectors: allowed ${c.label} · ${short} without asking (${act} is handed over in this project)`);
    return { behavior: "allow" };
  }
  blocked.set(projectId, [...(blocked.get(projectId) || []), { tool: short, label: c.label }]);
  log(`connectors: refused ${c.label} · ${short} (no approval)`);
  return {
    behavior: "deny",
    message: g
      ? `Refused: the person approved a fixed number of ${c.label} calls and they are used up. Tell them what is still missing and its cost, add a new cost card, and stop.`
      : `Refused: this would spend the person's ${c.label} credits and they have not approved it. First find the cost with ${c.label}'s own free tools (estimate, price, cost, balance). Then tell the person what you will make, how many, the total cost and their balance, end your message with the cost card described in your instructions, and stop. Do not try this again in this turn.`,
  };
};

// for the app's own click-through test only (dev/shots-lab.mjs sets RAS_TEST_HOOKS): the decision, callable from the test
if (process.env.RAS_TEST_HOOKS) globalThis.__rasDecideTool = decideTool;

// ── what Claude is told ───────────────────────────────────────────────────────────────────────────────────────
export const connectorNotes = (inbox) => {
  const on = enabledConnectors();
  if (!on.length)
    return [
      "Connectors (MCP tools such as image, voice or research services): the person has not switched any on for their videos, so do not try to use them. When a video needs a voice-over or pictures, the choices you give them are: they send their own files in the chat, or they switch a connector on under Connectors in the app and you make them with it.",
    ];
  return [
    `Connectors the person switched on for their videos: ${on.map((c) => `${c.label} (its tools start with mcp__${c.prefix}__)`).join("; ")}. Every other connector is off: do not try it.`,
    "They switched these on to have them used, so notice them. Before you plan a video, find out what each one can make (voice-overs, pictures, music, video clips): look through its tools with ToolSearch, which is free. Whenever the video needs something a connector can make, do not go without it or draw it in code on your own decision, and do not say that no voice or picture tool is set up: name the connector and ask the person whether to use it. That question belongs in the list that ends your plan.",
    "A connector listed above can be late or missing in one request: Claude Code fetches the person's connectors when a request starts, and on a slow connection one arrives after the request has begun, or not at all. So never tell the person that a connector is not connected from a list or a guess. When you need it, look for its tools with ToolSearch. If none are found, carry on with something else for a moment and look once more. Only if they are still not there: tell the person in one plain sentence that you tried it twice and could not reach it, ask them to open Connectors in the app and see whether it is switched on and shown as connected there, and to send their message again. Do not work around it and do not say it is switched off.",
    "The spending rule, which never bends: looking things up with a connector is free to do, but anything a connector generates, creates, changes or sends costs the person's own credits there, and the app refuses it until they have approved the cost.",
    "1. Before generating anything, find the cost with the connector's own free tools (estimate, price, cost, balance). If the connector cannot tell you the cost, say so plainly.",
    "2. Tell the person in plain words what you will make, how many, the total cost and their balance.",
    '3. End that message with a cost card, exactly this block, with nothing after it:\n```approval\n{"connector": "<its name as listed above>", "what": "<what will be made, under 12 words>", "cost": "<the total, e.g. 36 credits>", "balance": "<their balance, or unknown>", "calls": <how many generating calls you will make>}\n```',
    "4. Then stop. Generate nothing in that turn. The person presses Approve on the card; only then does the app let those calls through, only that many, and only in your next turn.",
    "5. An approval covers only what its card said. Anything more, or a retry that costs again, needs a new card.",
    `Save what a connector makes into this project's folder (${inbox}/) and bring it into the video with the kit's own tools.`,
  ];
};

/** What the AI is told about connectors in Reverse Engineer Any Style: one use, the voice, after the person chose it. */
export const labConnectorNotes = (inbox, engine = "claude") => {
  // connectors and their cost approval are built on Claude Code; with Codex there are none
  if (engine === "codex") return ["Connectors (MCP tools such as voice services): not available with this engine in this app yet. Do not use any MCP tool. If the person chooses a connector for the voice, tell them in one plain sentence that connectors work when the app's engine is Claude, and offer the free local voice instead."];
  const on = enabledConnectors();
  const head =
    "Connectors (MCP tools such as voice services) have one use in Reverse Engineer Any Style: the spoken voice of a montage or demo video of your own, and only after the person pressed “Use my connector” when you asked about the voice (the app knows their press; recording the answer yourself does not open a connector). Only the words of your own script go to it: the app refuses a call that carries a file, a picture, sound or a link. Never send a reference video, a frame of one or any sound from one to a connector, and use no connector for anything else here: until the person has chosen it, the app refuses every connector call.";
  if (!on.length) return [head, "The person has not switched any connector on. If they choose a connector for the voice, tell them in one plain sentence to switch their voice service on under Connectors in the app, and to send their message again."];
  return [head, `Connectors the person switched on: ${on.map((c) => `${c.label} (its tools start with mcp__${c.prefix}__)`).join("; ")}. Find a voice tool among them with ToolSearch, which is free. Every other connector is off: do not try it.`, ...connectorNotes(inbox).slice(2)];
};

/** Take a cost card out of Claude's message. Returns { text, card } (card is null when there is none). */
export const takeCostCard = (text) => {
  const m = String(text || "").match(/```approval\s*\n([\s\S]*?)\n```\s*$/) || String(text || "").match(/```approval\s*\n([\s\S]*?)\n```/);
  if (!m) return { text, card: null };
  let card = null;
  try {
    const j = JSON.parse(m[1]);
    card = { connector: String(j.connector || "").slice(0, 80), what: String(j.what || "").slice(0, 200), cost: String(j.cost || "unknown").slice(0, 80), balance: String(j.balance ?? "unknown").slice(0, 80), calls: Math.max(1, Math.min(80, Math.round(Number(j.calls)) || 1)) };
  } catch {}
  return { text: String(text).replace(m[0], "").trimEnd(), card };
};
/** While Claude is still writing, never show a half-written card. */
export const hideCostCard = (text) => String(text || "").replace(/```approval[\s\S]*$/, "").trimEnd();
