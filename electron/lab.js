// Reverse Engineer Any Style.
// The person gives 1 to 5 videos of an animation style they like. Their own AI works as it would in any Claude Code
// session with HyperFrames, with a few instructions on top (guidance, not law): it looks at how the style is drawn,
// lit and animated, builds it as a plain HyperFrames project, copies a stretch of the person's own video with it
// (20, 30 or 40 seconds, their choice) and shows its best version next to theirs until the person approves. Then
// it asks what a new demo video in the style should be about and how it should be written (the person's saved
// writing style, a structure of their own, or the structure of their video's narration), makes it, writes the
// style's guide (what to make, how, to what quality) and packs the style, which the person saves as a style of
// their own, can change later (a new version, "Update my style") and can share as one kit file.
//
// Measured on 6 December 2026, on the same 20-minute reference: a plain Claude Code session showed a style and a
// sample after 15 minutes, 64 requests and 22 pictures; this section, with the long routine it then prescribed
// (measuring, a shot-by-shot copy of the person's own video, a reviewer after every round, helpers), needed
// 1 hour 46 minutes, 509 requests and 223 pictures. So the routine went, and the AI is left to work its own way.
// A project begun the earlier way is still finished that way (the kit keeps those pages apart).
//
// The section has its own kit, the Style Lab (styles/style-lab, installed like a style into
// <projects>/Reverse Engineering/). One reverse-engineering project is a folder in its projects/, and the
// kit's own record keeper (tools/lab.mjs) writes where the project stands into its lab.json. The page reads
// that file; every change to it goes through the kit's tool.
//
// A lab project has a chat like a film has (chat.js treats both alike), but it is kept in a list of its own, so
// it never shows up among the person's videos.
import { shell } from "electron";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { callBridge } from "./bridge.js";
import { log } from "./log.js";
import { ensureDir, userData } from "./paths.js";
import { childEnv, which } from "./proc.js";
import { safeFolderName } from "./win.js";
import { store } from "./store.js";
import { getStyle, installStyle, isNewer, kitEntries, kitVersion, kitVersions, markKitVersion, missingTools, shippedStyle, styleBeingRemoved, styleState, unpackKit, updateInstalledKit, userStylesDir, workspaceOf } from "./styles.js";

export const LAB_STYLE = "style-lab";
const TOOL = "tools/lab.mjs";
const VIDEO = /\.(mp4|mov|webm|mkv|m4v)$/i;
/** The four steps, in order; the one marked `gate` waits for the person's decision. */
export const STEPS = [{ id: "intake" }, { id: "plan" }, { id: "scene", gate: true }, { id: "save" }];

const STEP_NAMES = { intake: "Your videos", plan: "Reading the style", scene: "Seeing the style recreated", save: "Your style" };
/** What the lab's record keeper is asked to do, in plain words for the chat ("Step 2 done: Reading the style"); null for any other command. */
export const describeStepMove = (command) => {
  const cmd = String(command || "");
  const m = cmd.match(/tools[\\/]lab\.mjs["']?\s+stage\s+\S+\s+([a-z]+)\s+([a-z-]+)/);
  const n = m ? STEPS.findIndex((s) => s.id === m[1]) + 1 : 0;
  if (n) {
    // while a step runs, the AI says what it is on: that is the line worth showing
    const on = m[2] === "running" ? cmd.match(/--progress\s+(?:"([^"]+)"|'([^']+)'|(\S+))/) : null;
    if (on) return `${STEP_NAMES[m[1]]}: ${(on[1] || on[2] || on[3]).slice(0, 80)}`;
    if (m[1] === "save" && m[2] === "needs-you") return "A question for you about the demo video"; // the last step waits for an answer, not for a look
    const said = { running: "started", done: "done", "needs-you": "ready for you to look at", approved: "approved", blocked: "cannot go on yet", waiting: "set back" }[m[2]];
    return said ? `Step ${n} ${said}: ${STEP_NAMES[m[1]]}` : null;
  }
  if (/tools[\\/]lab\.mjs["']?\s+look\b/.test(cmd)) return "Looking at your videos as a whole";
  if (/tools[\\/]lab\.mjs["']?\s+frame\b/.test(cmd)) return "Looking at moments of your videos up close";
  if (/tools[\\/]lab\.mjs["']?\s+strip\b/.test(cmd)) return "Looking at how things move in your videos";
  if (/tools[\\/]lab\.mjs["']?\s+style\b/.test(cmd)) return "Starting your style";
  if (/tools[\\/]lab\.mjs["']?\s+show\b/.test(cmd)) return "Putting its video in front of you";
  if (/tools[\\/]lab\.mjs["']?\s+demo\b/.test(cmd)) return "Starting the demo video in your style";
  if (/tools[\\/]lab\.mjs["']?\s+package\b/.test(cmd)) return "Packing your style and checking that it installs and renders";
  if (/tools[\\/]lab\.mjs["']?\s+scene\b/.test(cmd)) return "Choosing the scene to recreate, and measuring it";
  if (/tools[\\/]lab\.mjs["']?\s+compare\b/.test(cmd)) return "Putting its scene next to yours and scoring it";
  return null;
};

const all = () => store.get("labs", []);
const saveAll = (list) => store.set("labs", list);
// in the chat a lab project stands where a film project stands: same fields, plus `lab`
const asSubject = (x) => (x ? { ...x, lab: true, styleId: LAB_STYLE, film: x.slug } : null);
export const getLab = (id) => asSubject(all().find((x) => x.id === id));
export const updateLab = (id, patch) => {
  const list = all();
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...patch, updatedAt: Date.now() };
  saveAll(list);
  return asSubject(list[i]);
};
/** The model and effort a lab project uses with one engine ("" = whatever Settings says). */
export const setLabAi = (id, engine, choice = {}) => {
  const x = getLab(id);
  if (!x) return null;
  const now = { model: "", effort: "", ...(x.ai?.[engine] || {}) };
  if ("model" in choice) now.model = String(choice.model || "").slice(0, 80);
  if ("effort" in choice) now.effort = String(choice.effort || "").slice(0, 12);
  return updateLab(id, { ai: { ...(x.ai || {}), [engine]: now } })?.ai?.[engine] || now;
};

const kit = () => getStyle(LAB_STYLE);
const workspace = () => workspaceOf(kit());
const dirOf = (x) => path.join(workspace(), "projects", x.slug);
const tool = (argv, opts) => callBridge(workspace(), TOOL, argv, opts);
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const within = (root, rel) => {
  const p = path.resolve(root, ...String(rel || "").split(/[\\/]+/));
  return p.startsWith(root + path.sep) ? p : null;
};

// ── a newer kit than the one installed ────────────────────────────────────────────────────────────────────────
// The lab's own files (its tools, its guide for the AI, the skeleton for new styles) are nobody's to edit, so when
// the app carries a newer kit than the installed one, they are simply replaced. The person's projects are not
// part of the kit and are left alone; the kit's record keeper then carries each project's record over to the
// current steps (tools/lab.mjs does that the first time it reads one). Files the newer kit no longer has are
// removed, so the AI does not find two guides.
const KIT_LIST = ".kit-files.json";
const GONE_SINCE_1 = [".claude/skills/reverse-engineer/references/FEASIBILITY.md", "templates/style-kit/tools/preview.mjs"]; // an install of version 1 kept no list
let busy = () => false;
/** chat.js tells the lab how to ask whether the AI is at work in one of its projects (the kit is not replaced meanwhile). */
export const setLabBusy = (fn) => {
  busy = fn;
};
const refreshKit = (style) => {
  const ws = workspaceOf(style);
  const v = kitVersions(style);
  if (!v.shipped || v.shipped === v.installed) return false;
  if (all().some((x) => busy(x.id))) return false; // not under the AI's hands: next time
  try {
    const inKit = [...fs.readFileSync(style.kitPath, "utf8").matchAll(/^<!-- FILE: (.+?) -->$/gm)].map((m) => m[1].trim());
    // The record of the kit's files in the folder has had two shapes: a list of paths (written here by earlier
    // versions of the app) and path → fingerprint (what an install writes since styles.js keeps installed kits up
    // to date). Both are read. An install of version 1 kept no record, so its two known leftovers are added.
    const listed = readJson(path.join(ws, KIT_LIST))?.files;
    const recorded = Array.isArray(listed) ? listed : listed && typeof listed === "object" ? Object.keys(listed) : [];
    const before = [...new Set([...recorded, ...(!listed || /^1\./.test(String(v.installed || "1.")) ? GONE_SINCE_1 : [])])];
    const u = unpackKit(style.kitPath, ws, { force: true });
    let removed = 0;
    for (const rel of before) {
      if (inKit.includes(rel)) continue;
      const p = within(ws, rel);
      if (p && !p.startsWith(path.join(ws, "projects") + path.sep) && fs.existsSync(p)) {
        fs.rmSync(p, { force: true });
        removed++;
      }
    }
    // written in the shape styles.js uses (path → fingerprint), so the two parts of the app read the same record
    fs.writeFileSync(path.join(ws, KIT_LIST), JSON.stringify({ version: v.shipped, files: Object.fromEntries(kitEntries(style.kitPath).map((e) => [e.rel, createHash("sha1").update(e.text).digest("hex")])) }) + "\n");
    markKitVersion(style);
    // every project's record is carried over to the current steps now, so the page reads them right
    const node = which("node");
    if (node) spawnSync(node, [TOOL, "list"], { cwd: ws, env: childEnv(), windowsHide: true, stdio: "ignore", timeout: 20000 });
    log(`lab: the installed kit was brought from ${v.installed || "an unmarked version"} to ${v.shipped} (${u.written} file(s) written, ${removed} removed); projects kept`);
    return true;
  } catch (err) {
    log(`lab: the installed kit could not be updated (${err.message})`);
    return false;
  }
};

/** Is the lab set up on this computer? (From files only; an installed kit older than the app's is brought up to date first.) */
export const labState = () => {
  const style = kit();
  if (!style || !fs.existsSync(style.kitPath)) return { available: false, state: "missing", count: all().length };
  if (styleState(style).state === "ready") refreshKit(style);
  const st = styleState(style);
  return { available: true, id: LAB_STYLE, name: style.name, state: st.state, workspace: st.workspace, missing: missingTools(style), setup: style.setup || {}, steps: style.steps || [], count: all().length };
};
const ready = () => {
  const s = labState();
  if (s.state !== "ready") throw new Error("Set up Reverse Engineer Any Style first.");
};

// ── where the chat's files go, and what the AI is told ────────────────────────────────────────────────────────
/** The places of a lab project, in the shape chat.js uses for a film's. */
export const labPaths = (x) => {
  const ws = workspace();
  const dir = dirOf(x);
  return { style: { ...kit(), noun: "style" }, workspace: ws, film: dir, out: path.join(dir, "out"), inbox: path.join(dir, "inbox"), info: { dir: `projects/${x.slug}` } };
};

/**
 * The app's note for a reverse-engineering chat (the kit's CLAUDE.md and its reverse-engineer skill hold the
 * method; this says where the AI is, how the page and the chat work together, and what the app expects).
 */
export const labNote = (x, engine = "claude") => {
  const p = x.slug;
  const rec = readJson(path.join(dirOf(x), "lab.json"));
  // Since 3.1 of the lab the person chooses, after the AI has looked: a montage of the AI's own in the style (the
  // quick way; it is also the style's demo video), or a stretch of their own video copied scene by scene. (The
  // owner's words, 7 December 2026: "the model is going to first analyze the video and then ask… with options to
  // click"; "just do what Claude did: take a look at the video, recreate the style, and then create a 30-second
  // montage"; scene by scene in the order the AI itself said would have saved the time.) The note covers both,
  // because it is fixed when the conversation starts, before the choice.
  if (rec?.way === "direct" && rec.first !== undefined)
    return [
      `You are working inside KovStudio, a desktop app, in its section "Reverse Engineer Any Style". The person gave a few videos of an animation style they like. This is an ordinary Claude Code session with a few instructions on top: work as you would in any coding session with HyperFrames, with your own method and every tool, command and skill you normally have. Nothing is switched off here. The job is the one you would do if someone gave you a video in a plain session and said "recreate this video's style so I can make videos in it": you look at how the style is drawn, lit and animated, tell the person what you found, and ask how they want to see it: as a montage of your own in the style, or scene by scene on a stretch of their own video. You build the style in code and show what they chose. After they approve it you finish the style so they can save it. They write to you in the chat panel; beside it the app shows the four steps and what you made, with three choices when it is ready: Approve, Keep working, or a change in their own words.`,
      "The main focus of this job is the style's likeness: a video in your style has to look as if the same people made it as theirs. The same kind of drawing, light, characters, movement, pace and sound. Reach the best quality you can without wasting the person's time: put the precision where a viewer looks (framing, the figures' size and proportions, the light, the timing of what happens, the big movements), and do not polish what nobody would see.",
      "What you are told here, in CLAUDE.md and in the skill is guidance, not law: it says what has usually worked and what to look for. Weigh it against the situation and decide for yourself. Only what CLAUDE.md lists under “What is fixed” does not bend, because the app or the person's safety depends on it.",
      `This project is "${x.title}": the folder projects/${p}/ in this folder (its name in the lab's tools is "${p}"). Work on this project only. CLAUDE.md in this folder and its reverse-engineer skill (.claude/skills/reverse-engineer/SKILL.md) hold the rest: what a good run looks like, which tools have usually worked, what is fixed, and the handful of commands that keep this page in step. Start every request with: node tools/lab.mjs status ${p}`,
      ...(engine === "codex" ? ["This folder's instructions were written for an AI coding agent called Claude. They are yours now: read CLAUDE.md in this folder before anything else and take it as your own instructions. Where a document says “Claude”, it means you. Open .claude/skills/reverse-engineer/SKILL.md, and the HyperFrames pages beside it (.claude/skills/hyperframes/SKILL.md, hyperframes-cli, media-use) when you write, check or render."] : []),
      "The app has already installed and checked the lab, created this project and copied the person's videos into its reference/ folder (step 1 is done). Skip setup questions. The guide on disk is the authority: if you read CLAUDE.md or the skill earlier in this conversation and they have changed, read them again.",
      "First look at their videos, say in three or four plain lines what kind of style it is, and record it (node tools/lab.mjs stage … plan done …). Then ask how they want to see the style, and stop. Ask in one short line (“How do you want to see it: a montage, or scene by scene?”) and do not describe the two yourself: the app puts both under your message as buttons, with what each one is (a montage: scenes of your own in the style, the quick way; scene by scene: a stretch of their own video copied shot by shot and shown next to theirs, much more work). The question is the last thing in your turn: start nothing before it that keeps running (no measurement or command in the background, no helper), and do not wait for anything after it, so that their answer reaches you at once. Their answer arrives as a message that begins “Montage:” or “Scene by scene:” and is recorded already; if they choose in their own words, record it: node tools/lab.mjs first … montage (or copy).",
      "After their choice you do not stop for permission along the way. Build the style and what they chose, check your frames against theirs by eye (a figure next to a figure, a room next to a room) and fix what a viewer would notice first. Try to get it right the first time: the first version you show should be the best you can make, one the person can approve as it is, not a draft to see what they say. Then show it (node tools/lab.mjs show …) and stop. The light, the characters and how they move (a walk, a gesture, a mouth when someone talks), and the sound deserve as much of your attention as the drawing.",
      "A montage is a run of short scenes, one for each main kind of scene in their videos, with characters, words and a topic of your own. It is the style's demo video and travels with the saved style, so nothing from their videos is in it. After it the person may ask for more (a demo video on a topic of theirs, another scene): make it and show it the same way.",
      "Scene by scene: follow .claude/skills/reverse-engineer/references/COPY.md in its order, once. Measure before building (the exact cuts, a strip of every shot, a short spec per shot); build the shared parts (the figure, each room's light) once, match them and freeze them; then the shots side by side, with helpers; render, one independent reviewer, fix its top findings; two rounds at most; show it with --beside. A copy of their video never travels with the style: after its approval you ask what a demo video should be about (node tools/lab.mjs stage … save needs-you --summary …), then node tools/lab.mjs demo … and make that one.",
      "The sound, once they have chosen: find where the sound effects in their video fall and what kind they are (node tools/lab.mjs measure … sound --download-ok), then put matching ones from HyperFrames' own library on the same kinds of action; where the library has nothing close, make one that matches.",
      "A spoken voice is never made on your own. When your montage or a demo video has a script and a voice would fit, say so in one short line (a voice gives the proper feel of how the sound matches the style), put the question on the page with node tools/lab.mjs ask … voice, and end your turn with nothing left running. The app shows three buttons, and the answer arrives as a message that begins “Voice:”, recorded already (given in their own words, record it: node tools/lab.mjs voice … local, connector or none). Local: a free, open voice that runs on this computer (HyperFrames' own local voice is the usual one); say in one line what you install and how big. It is good enough for a test, not for a video they publish. Connector: a voice service the person switched on under Connectors (ElevenLabs, Higgsfield and the like), the quality for publishing; the rules for connectors at the end of this note apply. None: sound effects and music only. Sound effects and music need no question.",
      "Free and open tools are yours to use, and to install when the job needs one that is missing (a speech-to-text engine such as Whisper or WhisperX, a Python or npm package, a font): say in one line what you fetch and roughly how big, and go on. A missing tool is something to install, not a reason to do without. Nothing paid, no account or API key, and nothing that asks for a password.",
      "The person's answer to what you show. A message that begins “Approved:” comes from the app's Approve button: the approval is recorded already. “Keep working” means they see the gap and leave the how to you: improve the weakest points and show it again. Anything else is a change in their words: make exactly that and show it again. If they approve in their own words in the chat, record it with --by member, as the skill says. Never approve on your own. What they ask for about the look you write down at once, in their words (node tools/lab.mjs demand …); agreeing with them changes nothing, the picture has to change.",
      "After the approval (and, after a copy, the demo video), finish the style: STYLE.md so that an AI that never saw this project knows what to make, how to make it and what quality it must reach; style.json; and node tools/lab.mjs package … (it packs the style, installs it in a fresh folder and makes a video with it). After a montage there is no second video to make: the montage is the style's demo. Tell the person to press Save as my style, and where the kit file is. A change they ask for later: node tools/lab.mjs update …, make it, show it, package again, and they press Update my style.",
      "Most people here are beginners and not programmers. Write short, plain sentences. Say in a line what you are about to do, and afterwards what you found. Name the weakest point of what you show yourself.",
      "The app has no live preview in this section: do not start hyperframes preview, and do not open a browser, a player, a studio or the HyperFrames desktop app. HyperFrames' own pages ask for stops of their own (three storylines to pick from, an approval of its Studio preview before a render): none of those here; the person's stops are the ones on this page: their choice, and what you show. Never ask the person to type commands in a terminal. Do not run tools/studio.mjs of the lab: that is the app's own bridge.",
      "When you make a picture or a video (a sheet of frames, a snapshot, a render), print the file's full path on its own line: the app shows it in the chat. Keep every file you make inside the project folder, never in a temporary folder: the app can only show files from here.",
      `Files the person attaches are copied into projects/${p}/inbox/ and arrive as paths in their message. A picture they send is for you to look at: open the file before you answer.`,
      "Everything stays on this computer. Never send a reference video, a frame of one or any sound from one to an outside service, and do not use HyperFrames' cloud, publishing, sharing, sign-in, paid plans or generated media here. A connector (MCP tool) has one use in this section, the voice the person chose it for; nothing of the reference videos ever goes to one. Never play sound or video aloud; check sound by measurement.",
      "Their content never travels with the style: a copy of their video stays in this project, and the style with its montage or demo video has characters, a story and words of its own. No logo, character, shot, script, on-screen text, music or sound from the reference videos, and no frame or file cut from them, goes into the style.",
      "Helpers (subagents: the Agent tool, called Task in older versions; with Codex, its helper agents) are available here as in any session, and whether to use them is your decision: use them whenever you judge they make the work faster or better, and work alone when they do not.",
    ];
  // begun on 7 December 2026 with the lab's 3.0: a stretch of the person's own video copied first (kept for those projects)
  if (rec?.way === "direct")
    return [
      `You are working inside KovStudio, a desktop app, in its section "Reverse Engineer Any Style". The person gave a few videos of an animation style they like. This is an ordinary Claude Code session with a few instructions on top: work as you would in any coding session with HyperFrames, with your own method and every tool, command and skill you normally have. Nothing is switched off here. You look at how the style is drawn, lit and animated, build it in code, copy a stretch of the person's own video with it, and show them your best version next to theirs. After they approve it you make a new demo video in the style and finish the style so they can save it. They write to you in the chat panel; beside it the app shows the four steps and what you made, with three choices when your copy is ready: Approve, Keep working, or a change in their own words.`,
      "The main focus of this job is likeness. Your copy has to look, move and sound like the person's video, at its quality: the same drawing, light, movement, timing and kind of sound. Everything else here serves that. What it costs in work is no reason to stop: do not save pictures, passes, helpers or time at the price of likeness. Work as long and as thoroughly as you would in any session where someone asked you to match a video exactly.",
      "What you are told here, in CLAUDE.md and in the skill is guidance, not law: it says what has usually worked and what to look for. Weigh it against the situation and decide for yourself. Only what CLAUDE.md lists under “What is fixed” does not bend, because the app or the person's safety depends on it.",
      `This project is "${x.title}": the folder projects/${p}/ in this folder (its name in the lab's tools is "${p}"). Work on this project only. CLAUDE.md in this folder and its reverse-engineer skill (.claude/skills/reverse-engineer/SKILL.md) hold the rest: what a good run looks like, which tools have usually worked, what is fixed, and the handful of commands that keep this page in step. Start every request with: node tools/lab.mjs status ${p}`,
      ...(engine === "codex" ? ["This folder's instructions were written for an AI coding agent called Claude. They are yours now: read CLAUDE.md in this folder before anything else and take it as your own instructions. Where a document says “Claude”, it means you. Open .claude/skills/reverse-engineer/SKILL.md, and the HyperFrames pages beside it (.claude/skills/hyperframes/SKILL.md, hyperframes-cli, media-use) when you write, check or render."] : []),
      "The app has already installed and checked the lab, created this project and copied the person's videos into its reference/ folder (step 1 is done). Skip setup questions. The guide on disk is the authority: if you read CLAUDE.md or the skill earlier in this conversation and they have changed, read them again.",
      "You do not stop for permission along the way. Look, say in three or four plain lines what kind of style it is and which stretch of their video you will copy, build, and work on your copy by yourself: they see your best version, not every try. Try to get it right the first time: the first version you show should be the best you can make, one the person can approve as it is, not a draft to see what they say. Work until it matches: after every build put frames of yours next to their frames of the same moments (every shot, several moments in each, and strips of consecutive frames for the movement), write down what differs, fix it, render and compare again. One round of comparing is not enough, and no shot is left uncompared. Look at as many pictures of their video as you need. Show it next to theirs (node tools/lab.mjs show … --beside …) when you can no longer name a difference a viewer would notice, or when you have reached what code can do and can say exactly what is still different; then stop. The light, how the figures move (a walk, a gesture, a mouth when someone talks) and the sound deserve as much of your attention as the drawing.",
      "The sound is part of the likeness. Transcribe what is said, with the time of every word (node tools/lab.mjs measure … script --download-ok: speech-to-text on this computer, with Whisper), find where the sound effects fall (node tools/lab.mjs measure … sound --download-ok), and put matching sounds on the same actions at the same moments.",
      "Free and open tools are yours to use, and to install when the job needs one that is missing (a speech-to-text engine such as Whisper or WhisperX, a Python or npm package, a font): say in one line what you fetch and roughly how big, and go on. A missing tool is something to install, not a reason to do without. Nothing paid, no account or API key, and nothing that asks for a password.",
      "The person's answer to your copy. A message that begins “Approved:” comes from the app's Approve button: the approval is recorded already. “Keep working” means they see the gap and leave the how to you: improve the weakest points and show your best version again. Anything else is a change in their words: make exactly that and show it again. If they approve in their own words in the chat, record it with --by member, as the skill says. Never approve on your own. What they ask for about the look you write down at once, in their words (node tools/lab.mjs demand …); agreeing with them changes nothing, the picture has to change.",
      "After the approval comes a demo video in the style, on a topic of its own. Ask first, and wait for the answer: what should it be about, and how should it be written? If the person's saved preferences (given below, when they have any) hold a writing or script style, use that and say so; if not, ask whether they have a script structure of their own, want the structure of their video's narration (when it has one: transcribe it and take the structure only, never a sentence, a name or a fact), or leave it to you. Put the question on the page with node tools/lab.mjs stage … save needs-you --summary \"…\" and stop. When they have answered: node tools/lab.mjs demo …, build the demo video, and show it.",
      "Then finish the style: STYLE.md so that an AI that never saw this project knows what to make, how to make it and what quality it must reach; style.json; and node tools/lab.mjs package … (it packs the style, installs it in a fresh folder and makes a video with it). Tell the person the demo video is on their page, to press Save as my style, and where the kit file is. A change they ask for later: node tools/lab.mjs update …, make it, show it, package again, and they press Update my style.",
      "Most people here are beginners and not programmers. Write short, plain sentences. Say in a line what you are about to do, and afterwards what you found. Name the weakest point of what you show yourself.",
      "The app has no live preview in this section: do not start hyperframes preview, and do not open a browser, a player, a studio or the HyperFrames desktop app. HyperFrames' own pages ask for stops of their own (three storylines to pick from, an approval of its Studio preview before a render): none of those here; the person's stops are the two on this page, your copy and your question about the demo video. Never ask the person to type commands in a terminal. Do not run tools/studio.mjs of the lab: that is the app's own bridge.",
      "When you make a picture or a video (a sheet of frames, a snapshot, a render), print the file's full path on its own line: the app shows it in the chat. Keep every file you make inside the project folder, never in a temporary folder: the app can only show files from here.",
      `Files the person attaches are copied into projects/${p}/inbox/ and arrive as paths in their message. A picture they send is for you to look at: open the file before you answer.`,
      "Everything stays on this computer. Never send a reference video, a frame of one or any sound from one to an outside service, and do not use HyperFrames' cloud, publishing, sharing, sign-in, paid plans or generated media here. A connector (MCP tool) has one use in this section, the voice the person chose it for; nothing of the reference videos ever goes to one. Never play sound or video aloud; check sound by measurement.",
      "Their content never travels with the style: the copy of their video stays in this project, and the saved style with its demo video has characters, a story and words of its own. No logo, character, shot, script, on-screen text, music or sound from the reference videos, and no frame or file cut from them, goes into the style.",
      "Helpers (subagents: the Agent tool, called Task in older versions; with Codex, its helper agents) are available here as in any session, and whether to use them is your decision: use them whenever you judge they make the work faster or better. A reviewer that compares the two videos without your bias often sees what you miss, and separate shots can be built side by side.",
    ];
  return [
    `You are working inside KovStudio, a desktop app, in its section "Reverse Engineer Any Style". The person gave a few videos of an animation style they like. You read the style by yourself, recreate a stretch of one video (the length the person chose, 20 to 40 seconds) so that it is as identical to theirs as you can make it, show it next to theirs until they approve it, and then finish the style so they can save it as a style of their own. They write to you in the chat panel; beside it the app shows the four steps, what you made at each, and, when you have a round to show, both videos next to each other with three choices: Approve, Keep working, or a change in their own words.`,
    `Most people here are beginners and not programmers. Write short, plain sentences. Before each piece of work say in one or two sentences what you are about to do and why; after it say what you found, with the few numbers that matter. Explain a technical word the first time you use it.`,
    `This project is "${x.title}": the folder projects/${p}/ in this folder (its name in the lab's tools is "${p}"). Work on this project only.`,
    `This project was begun the earlier way (a stretch of the person's own video recreated next to theirs), and it is finished that way. Its guide is .claude/skills/reverse-engineer/references/classic/CLASSIC.md: the four steps with every command. The pages and playbooks named below and in that guide are in that same folder (references/classic/). CLAUDE.md in this folder holds what is fixed. Start every request with: node tools/lab.mjs status ${p}`,
    ...(engine === "codex" ? ["This kit's instructions were written for an AI coding agent called Claude. They are yours now: read CLAUDE.md in this folder before anything else and follow it as your own instructions. Where a document says “Claude”, it means you. Open .claude/skills/reverse-engineer/references/classic/CLASSIC.md and the reference pages it names, and follow them."] : []),
    "The app has already installed and checked the lab, created this project and copied the person's videos into its reference/ folder (step 1 is done). Skip setup questions.",
    "The guide on disk is the authority, and it has moved: if you read it earlier in this conversation, read CLAUDE.md and .claude/skills/reverse-engineer/references/classic/CLASSIC.md again before you go on, and follow what they say now (the length of the stretch, the reviewer, the playbooks, the person's wishes). A project begun earlier keeps everything read, measured and built then.",
    "You do not stop for permission along the way. After Start you read the style (step 2) and go straight on to recreating the stretch (step 3). When the style is read, write the person three or four plain lines before you go on: what kind of style it is and why, how you will build it, what will differ from their videos, and which stretch you will recreate. The one place you stop is when you have a round to show: set the scene to needs-you, tell the person in plain words what is close and what is not yet, name the weakest point yourself, and stop.",
    "Reading the style means looking closely. Measure how depth is made and the kinds of scene (node tools/lab.mjs measure <project> depth, then scenes), open the large sheets of every kind of scene and look at them yourself, and write down for each kind how it is made: perspective, what is sharp and what is soft, layers, shading, line, figures, type, motion. A reading made from small overview pictures is not a reading.",
    "You choose the tools yourself, per kind of scene, and say which and why. 2D animation and motion graphics: JavaScript with HyperFrames (HTML, SVG, Canvas). 2.5D: the same engine with layers in depth, and rooms drawn in real perspective where theirs are. 3D: Three.js inside HyperFrames for all animation and rendering, with its depth of field, ambient occlusion and ink lines where the look needs them; models in Three.js code, and in Blender when code cannot reach the quality (Blender builds the model, Three.js animates and renders it). One video can mix kinds. Before you build, open the playbook for each kind you chose (PLAYBOOK-2D.md, PLAYBOOK-2-5D.md, PLAYBOOK-3D.md, PLAYBOOK-MOTION.md beside the skill): they say how this app's own styles make characters, shading, rooms in perspective, depth of field, type, counters and maps, and which of those building blocks the new style's kit already holds. If the first choice turns out wrong, change it (node tools/lab.mjs style … --restart) instead of forcing it.",
    "The stretch: node tools/lab.mjs status says how many seconds the person wants. Choose the most demanding stretch of that length, from a cut to a cut, holding as many kinds of scene as you can. Rebuild every shot of it so that a viewer would take your version for theirs: the same composition, perspective, depth, figures, drawing, colours, type, motion and cuts. What is shown and said inside the stretch is recreated for this comparison only and never goes into the style. Work shot by shot: a still against their frame (node tools/lab.mjs pair) costs seconds, so use it until every shot is close, calibrate the hardest shots first and write the settings that made them match into the style's notes; then render the whole stretch and put it next to theirs with node tools/lab.mjs compare.",
    "Every round is read by an independent reviewer before the person sees it: a helper that never builds and only compares your video with theirs, moment by moment (the likeness-reviewer agent in .claude/agents/; with Codex, a helper agent that is given that file as its instructions). Start it after each compare with the project's name and the round's number, record what it found with node tools/lab.mjs review, fix what it lists, compare again. The lab refuses to show a round the reviewer has not read; a round it did not pass can be shown only after three reviewed rounds, with every open point named. Never write the review yourself when a helper can.",
    "What the person asks for about the look (“keep the depth”, “the doors must recede like in mine”, “match the quality”) you write down at once, in their words: node tools/lab.mjs demand <project> \"…\". The lab prints these wishes at every status and every round. Agreeing with the person changes nothing: a round that misses one of their wishes is not ready to show, and telling them they are right is not a fix.",
    "If the videos have a narrator, transcribe them and measure how the story is told (measure … script, then story), write your reading in analysis/STORY.md, and put a STORY-GUIDE.md into the finished style: the structure only (the hook, the parts, the rhythm of the sentences, how facts are fed, the ending), never a sentence, name or fact of theirs. A later video follows that guide when the person asks for the reference's way of telling a story.",
    "The person's answer to a round. A message that begins “Approved:” comes from the app's Approve button: the approval is recorded already, so go on to the last step. “Keep working” means they see the gap and leave the how to you: improve the weakest points and show a new round. Anything else is a change in their words: make exactly that and show a new round. If they approve in their own words in the chat, record it with --by member, as the skill says. Never approve on your own. If they ask for a longer or shorter stretch, set it with node tools/lab.mjs length <project> <seconds> and choose the stretch again.",
    "The finished style carries pages that let any later AI make videos at the level reached here: SCENES.md (one recipe per kind of scene), CALIBRATION.md (the settings that made it match), QUALITY.md (the quality bar), CHANGES.md, and STORY-GUIDE.md when there is a narrator. The skill's STYLE-DOCS.md page says how to write each; the lab refuses to pack a style without them. Packing also makes one kit file the person can give to anyone (tell them where it is).",
    "After the style is saved the person can come back here and ask for a change to it. Then: node tools/lab.mjs update <project> --note \"…\" (it raises the version), make the change in the style's kit, bring its pages in line, package and check again, mark the last step done, and tell them to press Update my style. A change that concerns one video only is made in that video, not here.",
    "The page keeps showing what tools/lab.mjs has written into the project's lab.json, so keep it true as you go: mark a step running when you start it, keep --progress current during long work (it is the one line the person sees meanwhile), and give each finished step a --summary in plain words with its pictures and pages as --artifact.",
    "If the style cannot be made in code (filmed people, photoreal generated video), say so in step 2, block the step with the reason, and build nothing.",
    "Free tools that are fetched on demand (measuring packages, splitting voice from music, the speech model, the render engine in the new style's own folder): the page told the person about them before they pressed Start, so say in one sentence what is fetched and roughly how big, and go on (--download-ok). A program the person must install (Blender, when a model truly needs it) you never install: block the step with the reason and tell them to open the system check on the app's Home page.",
    "Copy the style, never the content: no logo, character, shot, script, on-screen text, music or sound from the reference videos goes into the new style. The reference videos, everything cut from them and the recreated stretch stay in this project and are never packed; the finished style gets a short starter film on a neutral topic of your own.",
    "Everything stays on this computer. Never send a reference video, a frame of one or any sound from one to an outside service. A connector (MCP tool) has one use in this section, the voice the person chose it for; nothing of the reference videos ever goes to one.",
    "When you make a picture or a video (a sheet of frames, a comparison, a still), print the file's full path on its own line: the app shows it in the chat. Keep every file you make inside the project folder, never in a temporary folder: the app can only show files from here.",
    "Look at your own work, every time: open the sheets and stills you make and look at them yourself before you describe them, and never report something as done that you have not looked at. Never play sound or video aloud; check sound by measurement.",
    `Files the person attaches are copied into projects/${p}/inbox/ and arrive as paths in their message. A picture they send is for you to look at: open the file before you answer.`,
    "The app has no live preview in this section, and you do not open a browser, a player or a studio. Do not run tools/studio.mjs of the lab: that is the app's own bridge. Never ask the person to type commands in a terminal.",
    "What this costs is the person's to know: creating a style takes hours of your work and a large share of their own AI plan, once, and more the longer the stretch. The page says so before Start. When you show the first round, add one line on roughly how much work is still ahead.",
    // helpers (subagents) are switched on in this section: the reviewer always, others where parts are independent
    "Helpers (subagents: the Agent tool, called Task in older versions; with Codex, its helper agents) are switched on in this section, and you need no permission to use them. Always use the reviewer described above. Use up to three more at a time where parts are heavy and independent of each other (a 3D model, a set of building blocks, separate shots of the stretch, reading one kind of scene each). A helper does not see this conversation: give each a complete brief (the files to read, the frames to match, what done looks like), and look at what it returns before you rely on it. Helpers use the person's plan several times faster, so do small things yourself.",
  ];
};

/** What the app tells the AI about connectors here: none, so that nothing of the person's videos leaves the computer. */
export const LAB_CONNECTORS = "Connectors (MCP tools for pictures, voices, research) are switched off in Reverse Engineer Any Style, so that the reference videos and everything cut from them stay on this computer. Do not use any MCP tool here. The finished style can use the person's connectors later, in their own videos.";

// ── the projects ──────────────────────────────────────────────────────────────────────────────────────────────
const KIND = (p) => (/\.(jpe?g|png|webp|gif)$/i.test(p) ? "image" : /\.(mp4|mov|webm|m4v)$/i.test(p) ? "video" : /\.md$/i.test(p) ? "page" : "data");
const brief = (x) => {
  const dir = dirOf(x);
  const j = readJson(path.join(dir, "lab.json"));
  const stage = j?.stage || "intake";
  const first = j?.references?.[0]?.picture;
  return {
    id: x.id,
    title: x.title,
    slug: x.slug,
    createdAt: x.createdAt,
    updatedAt: Math.max(x.updatedAt || 0, j?.updatedAt || 0),
    exists: !!j,
    stage,
    status: j?.stages?.[stage]?.status || "waiting",
    verdict: j?.stages?.plan?.verdict || null,
    kind: j?.kind || null,
    rounds: j?.stages?.scene?.rounds?.length || 0,
    references: j?.references?.length || 0,
    cover: first ? within(dir, first) : null,
    finished: j?.stages?.save?.status === "done",
    styleId: j?.style?.id || null,
  };
};

export const listLabs = () =>
  all()
    .map(brief)
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

const slugFor = (title) => {
  let base = String(title)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  if (!base || !/^[a-z]/.test(base)) base = `style-${base}`.replace(/-+$/, "");
  base = safeFolderName(base); // "con", "nul", "aux" … cannot be folder names on Windows
  const taken = new Set(all().map((x) => x.slug));
  try {
    for (const n of fs.readdirSync(path.join(workspace(), "projects"))) taken.add(n);
  } catch {}
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
};

const cleanFiles = (files) => [...new Set((Array.isArray(files) ? files : []).filter((f) => typeof f === "string" && f))].slice(0, 12);

/** A new project from the person's videos. The kit's tool reads and copies them; no AI is needed for this step. */
export const LAB_LENGTHS = [20, 30, 40]; // how long the montage in the style is, in seconds (the person's choice)
export const createLab = async ({ title, files, seconds } = {}) => {
  ready();
  const videos = cleanFiles(files);
  if (!videos.length) throw new Error("Add at least one video of the style.");
  const bad = videos.find((f) => !VIDEO.test(f));
  if (bad) throw new Error(`${path.basename(bad)} is not a video this can read. Use mp4, mov, webm or mkv files.`);
  const name = String(title || "").trim().slice(0, 60) || "My style";
  const slug = slugFor(name);
  const length = LAB_LENGTHS.includes(Number(seconds)) ? Number(seconds) : LAB_LENGTHS[0];
  const made = await tool(["new", slug, "--name", name, "--seconds", String(length)]);
  if (!made.ok) throw new Error(`The project could not be created. ${made.error || ""}`.trim());
  const took = await tool(["intake", slug, ...videos]);
  if (!took.ok) {
    fs.rmSync(path.join(workspace(), "projects", slug), { recursive: true, force: true }); // only copies were in it
    throw new Error(took.error || "The videos could not be read.");
  }
  const x = { id: randomUUID(), title: name, slug, createdAt: Date.now(), updatedAt: Date.now(), sessionId: null, requests: 0 };
  saveAll([...all(), x]);
  log(`lab: project created (${slug}, ${took.data?.references?.length || 0} video(s))`);
  return { ...(await labDetails(x.id)), skipped: took.data?.skipped || [] };
};

/** More videos for a project that has not started yet (up to five in all). */
export const addLabVideos = async ({ id, files } = {}) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  const videos = cleanFiles(files).filter((f) => VIDEO.test(f));
  if (!videos.length) throw new Error("Those are not videos this can read. Use mp4, mov, webm or mkv files.");
  const took = await tool(["intake", x.slug, ...videos]);
  if (!took.ok) throw new Error(took.error || "The videos could not be read.");
  updateLab(id, {});
  return { ...(await labDetails(id)), skipped: took.data?.skipped || [] };
};

/** Everything the page shows about one project. */
export const labDetails = async (id) => {
  const x = getLab(id);
  if (!x) return null;
  const dir = dirOf(x);
  const j = readJson(path.join(dir, "lab.json"));
  // `v` is the file's own time and size: the page puts it into a video's address, so a file that changed (or was
  // still being written when it was first played) is fetched anew and never played from the page's memory
  const file = (rel) => {
    const p = within(dir, rel);
    let st = null;
    try {
      st = p ? fs.statSync(p) : null;
    } catch {}
    return st ? { path: p, rel, name: path.basename(p), kind: KIND(p), v: `${Math.round(st.mtimeMs).toString(36)}${st.size.toString(36)}` } : null;
  };
  const steps = STEPS.map((s) => {
    const st = j?.stages?.[s.id] || {};
    return { id: s.id, gate: !!s.gate, status: st.status || "waiting", summary: st.summary || "", verdict: st.verdict || null, reason: st.reason || "", progress: st.progress || "", score: st.score || null, artifacts: (st.artifacts || []).map(file).filter(Boolean) };
  });
  // the scene chosen for recreating, and every round shown so far (the AI's render next to the person's own)
  const sc = j?.scene || null;
  const scene = sc ? { ref: sc.ref, from: sc.from, to: sc.to, seconds: sc.seconds, shots: sc.shots || 0, why: sc.why || "", reference: file(sc.reference), picture: sc.picture ? file(sc.picture) : null } : null;
  // every film the AI showed: its copies of the person's video ("copy") and, after the approval, demo videos ("demo")
  const rounds = (j?.stages?.scene?.rounds || []).map((r) => ({ n: r.n, kind: r.kind === "demo" ? "demo" : "copy", at: r.at || 0, note: r.note || "", summary: r.summary || "", score: r.score || null, recreation: file(r.recreation), sideBySide: r.sideBySide ? file(r.sideBySide) : null, match: r.match ? file(r.match) : null })).filter((r) => r.recreation);
  const verdict = readJson(path.join(dir, "analysis", "verdict.json"));
  const style = j?.style || null;
  const install = style?.install ? within(dir, style.install) : null;
  const made = style?.id ? getStyle(style.id) : null;
  const madeState = made?.source === "lab" ? styleState(made) : null;
  const packedOk = !!(install && fs.existsSync(path.join(install, "style.json")) && fs.existsSync(path.join(install, "kit.md")));
  // the version that is packed in the project, against the one in the person's styles: a change made after saving
  const packedVersion = packedOk ? kitVersion(path.join(install, "kit.md")) || "" : ""; // reads the head of the file only; "" while the AI is packing it anew
  const kitFile = style?.kitFile ? within(dir, style.kitFile) : null;
  return {
    id: x.id,
    title: x.title,
    slug: x.slug,
    dir,
    exists: !!j,
    ai: x.ai || {},
    noun: "style",
    lab: true,
    requests: x.requests || 0,
    stage: j?.stage || "intake",
    kind: j?.kind || null,
    engine: j?.engine || "",
    carried: !!j?.before, // begun with the earlier eight-step version, carried over to the four steps
    direct: j?.way === "direct", // the style is a plain HyperFrames project, built the way the AI builds anywhere (false: the earlier routine)
    first: j?.way === "direct" ? (j.first === undefined ? "copy" : j.first) : "", // what the person chose to see first: "montage" (the AI's own scenes in the style) or "copy" (a stretch of their video, scene by scene); "" while they have not chosen
    choose: j?.way === "direct" && j.first === "" && j?.stages?.plan?.status === "done", // the AI has looked, and the person has not chosen yet
    ask: voiceOf(x, j).ask, // a question of the AI's that waits for one of the page's buttons: should this film have a spoken voice, and made how
    voice: voiceOf(x, j).answer, // their answer: "local" (the free voice on this computer), "connector" (a voice service of theirs) or "none"
    demo: !!j?.demo?.startedAt, // the copy is approved and set aside; the style's own demo video is being made or is there
    seconds: Number(j?.sceneSeconds) || (sc?.seconds ? Math.round(sc.seconds) : LAB_LENGTHS[0]), // how long a stretch the person wants recreated
    scene,
    rounds,
    references: (j?.references || []).map((r) => ({ n: r.n, name: r.name, seconds: r.seconds, width: r.width, height: r.height, fps: r.fps, audio: !!r.audio, path: within(dir, r.file), picture: r.picture ? within(dir, r.picture) : null })),
    steps,
    verdict: verdict && typeof verdict === "object" ? verdict : null,
    style: style ? { id: style.id, name: style.name, dir: within(dir, style.dir || `build/${style.id}`), packed: packedOk, state: madeState ? madeState.state : "not_added", version: packedVersion, installedVersion: madeState?.installedVersion || "", update: !!(madeState?.state === "ready" && packedVersion && madeState.installedVersion && isNewer(packedVersion, madeState.installedVersion)), kitFile: kitFile && fs.existsSync(kitFile) ? kitFile : null } : null,
  };
};

/** A page (FEASIBILITY.md, STYLE.md, …) or a table of numbers the AI wrote, as text for the page to show. */
export const readLabFile = ({ id, rel } = {}) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  const p = within(dirOf(x), rel);
  if (!p || !/\.(md|json|txt)$/i.test(p) || !fs.existsSync(p)) throw new Error("That file is not part of this project.");
  if (fs.statSync(p).size > 800e3) throw new Error("That file is too long to show here. Open it from the folder.");
  return { rel, name: path.basename(p), text: fs.readFileSync(p, "utf8") };
};

/** Remove a project. Its folder (the copies of the videos, the measurements, the unfinished kit) goes to the Trash. */
export const removeLab = async (id) => {
  const x = getLab(id);
  if (!x) return false;
  const dir = dirOf(x);
  if (fs.existsSync(dir) && dir.startsWith(path.join(workspace(), "projects") + path.sep)) await shell.trashItem(dir).catch(() => {});
  saveAll(all().filter((y) => y.id !== id));
  fs.rmSync(userData("chats", `${id}.json`), { force: true });
  log(`lab: project removed (${x.slug})`);
  return true;
};

/**
 * The person pressed Approve and continue on a step that was waiting for them. The approval is recorded by the
 * kit's own tool (which refuses one that is not on offer); the answer is the message that goes to the AI.
 */
const GATE_WORDS = {
  scene: "the recreated scene is good. Now finish the style: the starter film on a neutral topic, the style guide, pack it and run its acceptance check, and tell me when it is ready to save as my style.",
};
const GATE_WORDS_MONTAGE = {
  scene: "the montage is right. Now finish the style: the style guide and the card, then pack it and check it, and tell me when I can save it as my style.",
};
const GATE_WORDS_DIRECT = {
  scene: "your copy of my video is right. Now ask me what a new demo video in this style should be about and how it should be written, then make it, show it to me, and finish the style so I can save it.",
};
export const approveGate = async ({ id, step } = {}) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  if (!GATE_WORDS[step]) throw new Error("That step does not wait for an approval.");
  const r = await tool(["stage", x.slug, step, "approved", "--by", "member"]);
  if (!r.ok) throw new Error(r.error || "The approval could not be recorded.");
  updateLab(id, {});
  const rec = readJson(path.join(dirOf(x), "lab.json"));
  return `Approved: ${(rec?.way === "direct" ? (rec.first === "montage" ? GATE_WORDS_MONTAGE : GATE_WORDS_DIRECT) : GATE_WORDS)[step]}`;
};

/**
 * The person chose how to see the style, after the AI had looked: a montage of the AI's own in it, or a stretch of
 * their own video copied scene by scene. The choice is recorded by the kit's tool; the answer is the message that
 * goes to the AI.
 */
export const chooseFirst = async ({ id, first } = {}) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  const want = first === "montage" ? "montage" : first === "copy" ? "copy" : "";
  if (!want) throw new Error("Choose a montage or scene by scene.");
  const r = await tool(["first", x.slug, want]);
  if (!r.ok) throw new Error(r.error || "The choice could not be recorded.");
  updateLab(id, {});
  const seconds = Number(readJson(path.join(dirOf(x), "lab.json"))?.sceneSeconds) || LAB_LENGTHS[0];
  return want === "montage" ? `Montage: show me the original style in a ${seconds}-second montage of your own.` : `Scene by scene: copy ${seconds} seconds of the original video shot by shot, and show it to me next to it.`;
};

/**
 * The answer about a spoken voice, as it counts. "connector" counts only when the person pressed that button in the
 * app: the press is kept in the app's own record, with the question it answered. The kit's tool, which the AI runs,
 * writes the project's record and not this one, so the AI cannot switch connectors on for itself, and a new
 * question takes the answer back. Until the press the question stays on the person's page.
 */
function voiceOf(x, j) {
  const v = j?.voice;
  if (!v) return { ask: "", answer: "" };
  const pressed = x?.voiceByPerson?.answer === "connector" && x.voiceByPerson.askedAt === v.askedAt;
  const answer = v.answer === "connector" && !pressed ? "" : v.answer || "";
  return { ask: answer ? "" : "voice", answer };
}

/** How the person answered the AI's question about a spoken voice ("" when they were not asked or have not answered). */
export const labVoice = (id) => {
  const x = getLab(id);
  return x ? voiceOf(x, readJson(path.join(dirOf(x), "lab.json"))).answer : "";
};

/**
 * The person answered the AI's question about a spoken voice: the free voice on this computer (for a test), a voice
 * connector of theirs, or no voice. Recorded by the kit's tool; the answer is the message that goes to the AI.
 */
const VOICE_WORDS = {
  local: "Voice: use the local voice on this computer for now. It is fine for this test. For a video I publish I will give you the audio myself or connect a voice connector.",
  connector: "Voice: use my voice connector. Look at which connectors I have switched on, tell me which one you will use and what it costs, and wait for my approval of the cost.",
  none: "Voice: no voice. Sound effects and music only.",
};
export const chooseVoice = async ({ id, voice } = {}) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  if (!VOICE_WORDS[voice]) throw new Error("Choose the local voice, your connector, or no voice.");
  const r = await tool(["voice", x.slug, voice]);
  if (!r.ok) throw new Error(r.error || "The answer could not be recorded.");
  // the press itself, with the question it answers (see voiceOf): this is what opens a connector, nothing else does
  updateLab(id, { voiceByPerson: { answer: voice, askedAt: readJson(path.join(dirOf(x), "lab.json"))?.voice?.askedAt || 0, at: Date.now() } });
  return VOICE_WORDS[voice];
};

/**
 * Add the finished style to the person's own styles: the packed kit and its manifest are copied into the app's
 * folder for the person's styles, then installed like any style. Resolves { jobId, styleId }.
 */
export const installLabStyle = async (id) => {
  const x = getLab(id);
  if (!x) throw new Error("This project no longer exists.");
  const dir = dirOf(x);
  const j = readJson(path.join(dir, "lab.json"));
  const from = j?.style?.install ? within(dir, j.style.install) : null;
  const manifest = from ? readJson(path.join(from, "style.json")) : null;
  if (!manifest || !fs.existsSync(path.join(from, "kit.md"))) throw new Error("The style is not packed yet. Ask in the chat to finish the last step.");
  const styleId = String(manifest.id || "");
  if (!/^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$)[a-z][a-z0-9-]{0,47}$/.test(styleId)) throw new Error("The style's id is not usable. Ask in the chat to package it again."); // also no name Windows keeps for itself
  if (styleId === LAB_STYLE || shippedStyle(styleId)) throw new Error(`The app already has a style with the id "${styleId}". Ask in the chat to give the style another id.`);
  if (styleBeingRemoved(styleId)) throw new Error("This style is being removed. Save it as your style again in a moment."); // before anything is written
  const dest = ensureDir(path.join(userStylesDir(), styleId));
  const before = getStyle(styleId);
  const wasReady = before?.source === "lab" && styleState(before).state === "ready"; // read before the new kit file is in place
  fs.writeFileSync(path.join(dest, "style.json"), JSON.stringify({ ...manifest, contract: 1, source: "lab", kitFile: "kit.md", lab: undefined, madeIn: { labId: id, at: Date.now() } }, null, 2) + "\n");
  fs.copyFileSync(path.join(from, "kit.md"), path.join(dest, "kit.md"));
  for (const pic of fs.readdirSync(from).filter((f) => /^thumbnail\.(jpe?g|png|webp)$/i.test(f))) fs.copyFileSync(path.join(from, pic), path.join(dest, pic));
  if (wasReady) {
    // A change to a style that is already saved: its installed kit is brought to the new version. Files the person
    // changed in the installed style are kept, their videos are not touched. While a video's AI is at work in the
    // style, nothing is replaced under its hands: the update then happens the next time the style is looked at.
    const style = getStyle(styleId);
    const did = updateInstalledKit(style);
    const state = styleState(style);
    log(`lab: style ${styleId} ${did ? `updated from ${did.from} to ${did.to}` : "has a newer kit file; it is brought up to date when no AI is at work in it"}`);
    if (state.state !== "ready") return { jobId: installStyle(styleId), styleId, updated: true }; // new packages: the install finishes it
    return { styleId, updated: true, later: !did, version: state.installedVersion || "" };
  }
  // An install that never finished (unpacked, then stopped) and a newer kit file since: finishing the install would
  // keep every file already there and then call it the new version. The kit's own files are written anew first,
  // with the record of what they look like, so the install finishes on the new version for real.
  const half = getStyle(styleId);
  const halfWs = half ? workspaceOf(half) : null;
  if (before?.source === "lab" && halfWs && fs.existsSync(path.join(halfWs, "package.json"))) {
    try {
      const u = unpackKit(half.kitPath, halfWs, { force: true });
      fs.writeFileSync(path.join(halfWs, KIT_LIST), JSON.stringify({ version: kitVersion(half.kitPath), files: Object.fromEntries(kitEntries(half.kitPath).map((e) => [e.rel, createHash("sha1").update(e.text).digest("hex")])) }) + "\n");
      log(`lab: style ${styleId} had an unfinished install; its ${u.written} kit file(s) were written anew from the newer kit`);
    } catch (err) {
      log(`lab: style ${styleId}: the unfinished install could not be brought to the newer kit (${err.message})`);
    }
  }
  log(`lab: style ${styleId} added to the person's styles`);
  return { jobId: installStyle(styleId), styleId };
};
