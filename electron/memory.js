// Memory: short standing rules the member wants Claude to follow, so they say a thing once.
//   "Captions stay in the lower third."   "Never use red."   "Start every video with the question."
// A rule applies to all the member's videos, to one style, or to one video. The app keeps the rules itself and
// hands the ones that apply to Claude at the start of every request, so it works the same in every style.
// A rule gets in two ways: the member writes it on the Memory page, or Claude suggests one in the chat and the
// member presses Keep rule. Claude can never save a rule on its own.
import { randomUUID } from "node:crypto";
import { log } from "./log.js";
import { store } from "./store.js";

const SCOPES = ["all", "style", "project"];
const MAX_RULES = 200;
const all = () => store.get("memory", []);
const save = (list) => store.set("memory", list);
const tidy = (t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, 300);

export const listRules = () => all();

export const addRule = ({ text, scope = "all", styleId = null, projectId = null, source = "you" }) => {
  const rule = tidy(text);
  if (!rule) throw new Error("Write the rule first.");
  const s = SCOPES.includes(scope) ? scope : "all";
  if (s === "style" && !styleId) throw new Error("Choose the style this rule is for.");
  if (s === "project" && !projectId) throw new Error("Choose the video this rule is for.");
  const list = all();
  if (list.length >= MAX_RULES) throw new Error("Memory is full. Delete a rule you no longer need first.");
  const same = list.find((r) => r.text.toLowerCase() === rule.toLowerCase() && r.scope === s && (r.styleId || null) === (s === "style" ? styleId : null) && (r.projectId || null) === (s === "project" ? projectId : null));
  if (same) return same;
  const item = { id: randomUUID(), text: rule, scope: s, styleId: s === "style" ? styleId : null, projectId: s === "project" ? projectId : null, source: source === "claude" ? "claude" : "you", enabled: true, createdAt: Date.now() };
  save([...list, item]);
  log(`memory: rule added (${s}, from ${item.source})`);
  return item;
};

export const updateRule = (id, patch = {}) => {
  const list = all();
  const i = list.findIndex((r) => r.id === id);
  if (i < 0) return null;
  const next = { ...list[i] };
  if ("text" in patch) {
    const t = tidy(patch.text);
    if (!t) throw new Error("A rule cannot be empty. Delete it instead.");
    next.text = t;
  }
  if ("enabled" in patch) next.enabled = !!patch.enabled;
  list[i] = next;
  save(list);
  return next;
};

export const removeRule = (id) => {
  save(all().filter((r) => r.id !== id));
  return true;
};

/** A removed video takes its own rules with it. */
export const forgetProjectRules = (projectId) => save(all().filter((r) => !(r.scope === "project" && r.projectId === projectId)));

/** The rules that apply to one video, widest first. */
export const rulesFor = (project) =>
  all()
    .filter((r) => r.enabled !== false && (r.scope === "all" || (r.scope === "style" && r.styleId === project.styleId) || (r.scope === "project" && r.projectId === project.id)))
    .sort((a, b) => SCOPES.indexOf(a.scope) - SCOPES.indexOf(b.scope) || a.createdAt - b.createdAt);

// ── what Claude is told ───────────────────────────────────────────────────────────────────────────────────────
export const memoryNotes = (project, noun = "video") => {
  const rules = rulesFor(project).slice(0, 80);
  const where = { all: "all their videos", style: "this style", project: `this ${noun}` };
  const lines = [];
  if (rules.length) {
    lines.push(
      `The person's Memory: standing rules they saved. Follow every one of them in what you make here. They outrank the kit's defaults; only what the person asks for in this conversation outranks them.\n${rules.map((r) => `- (${where[r.scope]}) ${r.text}`).join("\n")}`,
    );
  } else lines.push("The person's Memory (their saved standing rules) is empty.");
  lines.push(
    [
      `Offering a rule: when the person states a lasting preference ("always…", "never…", "from now on…", "I don't like…", the same correction a second time, or how they get their voice-overs and pictures), make the change, then offer to remember it by ending your message with exactly this block, with nothing after it:`,
      "```remember",
      `{"rule": "<one short, concrete sentence>", "scope": "<all | style | project>"}`,
      "```",
      `"all" is for every video they make, "style" for videos in this style, "project" for this ${noun} only. The app shows the block as a card and saves the rule only if the person presses Keep rule. One rule per message, one preference per rule (their answers about the voice and the pictures may share one rule). Do not offer a rule that Memory already has, or one for a one-off change.`,
      "Inside this app, use this card for lasting preferences. Do not write them into the kit's own notes with the style-note skill: Memory is where the person sees and edits their rules.",
    ].join("\n"),
  );
  return lines;
};

/** Take an offered rule out of Claude's message. Returns { text, rule } (rule is null when there is none). */
export const takeRuleCard = (text) => {
  const m = String(text || "").match(/```remember\s*\n([\s\S]*?)\n```/);
  if (!m) return { text, rule: null };
  let rule = null;
  try {
    const j = JSON.parse(m[1]);
    const t = tidy(j.rule);
    if (t) rule = { rule: t, scope: SCOPES.includes(j.scope) ? j.scope : "all" };
  } catch {}
  return { text: String(text).replace(m[0], "").trimEnd(), rule };
};
