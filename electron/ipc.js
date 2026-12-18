// Everything the interface may ask the app to do. One handler per channel; the preload script only lets these
// channel names through.
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, shell, systemPreferences } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { setDecider } from "./approver.js";
import { answerHelpers, approveCost, chatHistory, clearChat, declineCost, dismissRule, keepRule, sendMessage, setAfterRun, setChatEmitter, stopMessage, usageSummary, sendAtOnce, sendNow } from "./chat.js";
import { decideTool, listConnectors, setConnector } from "./connectors.js";
import { claudeLogin, claudeLoginInTerminal, claudeStatus, installClaude, lastClaudeStatus } from "./claude.js";
import { codexLogin, codexLoginInTerminal, codexStatus, installCodex, lastCodexStatus } from "./codex.js";
import { anyAgentRunning, engineId, engineInfo, setEngine } from "./engines.js";
import { exportVideo } from "./exporter.js";
import { anyRunning, cancelJob, listJobs, setJobEmitter } from "./jobs.js";
import { addLabVideos, approveGate, chooseFirst, chooseVoice, createLab, getLab, installLabStyle, labDetails, labState, listLabs, readLabFile, removeLab, setLabAi } from "./lab.js";
import { logPath } from "./log.js";
import { addRule, forgetProjectRules, listRules, removeRule, updateRule } from "./memory.js";
import { currentProject, deliver, forgetProject, kovGet, kovSet, noteProject, projectSettings, projectsFolder, setProjectSettings, setProjectsFolder } from "./kov.js";
import { makeThumbnail } from "./thumbnail.js";
import { releaseProject } from "./remove.js";
import { projectsRoot, resource, userData } from "./paths.js";
import { posterOf } from "./posters.js";
import { childEnv, which } from "./proc.js";
import { base as mediaBase, closePreview, fileUrl, openPreview, previewTimeline, setPreviewEmitter, startPreviewServer, syncPreviewVoice } from "./preview.js";
import { allRenders, createProject, forgetFilms, getProject, importableFilms, importProject, listProjects, projectDetails, projectIdsOfStyle, projectPaths, removeProject, setProjectAi, updateProject } from "./projects.js";
// KovStudio has no membership gate and no auto-updater.
// `gate` is kept as a stand-in that always says "open", so the interface that expects it keeps working,
// and nothing is asked of any server.
const gate = {
  status: () => ({ state: "open", member: true, checkedAt: Date.now(), name: "", presence: false }),
  signOut: () => ({ state: "open", member: true }),
  setPresence: () => true,
  updateChanged: () => {},
  themeChanged: () => {},
  isOpen: () => true,
  focus: () => {},
};
const GROUP_NAME = "KovStudio";
import { store } from "./store.js";
import { checkStyle, installStyle, listStyles, ownStyleRemoval, removeOwnStyle } from "./styles.js";
import { checkSystem, installTool, lastSystemCheck, systemReport } from "./system.js";
import { setupTranscription, transcriptionStatus } from "./transcription.js";
// No auto-update: this app does not publish releases, and the check would have pulled someone else's over it.
const updateState = () => ({ state: "none", version: null, notes: "" });
const checkForUpdate = async () => updateState();
const startUpdate = async () => updateState();
const dismissUpdate = () => updateState();
const updateSeen = () => updateState();
const setUpdateEmitter = () => {};

const COMMUNITY = "";

let target = () => null;
/** main.js tells us which window is the interface; updates go only there. */
export const setBroadcastTarget = (fn) => {
  target = fn;
};
export const broadcast = (channel, payload) => {
  const w = target();
  if (w && !w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.send(channel, payload);
};

const inside = (root, p) => {
  const r = path.resolve(root);
  const f = path.resolve(String(p || ""));
  return f === r || f.startsWith(r + path.sep);
};
const ours = (p) => inside(projectsRoot(), p) || inside(userData(), p) || inside(resource("styles"), p);

const IMAGE = /\.(png|jpe?g|webp|gif|avif|heic|bmp|tiff?)$/i;
/** A file the member picked, dropped or pasted, with a small picture of it when it is an image. */
const describeFile = (p) => {
  let sizeMb = 0;
  try {
    sizeMb = Math.round((fs.statSync(p).size / 1e6) * 10) / 10;
  } catch {}
  let preview = null;
  if (IMAGE.test(p)) {
    try {
      const img = nativeImage.createFromPath(p);
      if (!img.isEmpty()) preview = img.resize({ height: 112 }).toDataURL();
    } catch {}
  }
  return { path: p, name: path.basename(p), sizeMb, image: IMAGE.test(p), preview };
};

/** The Getting started list on Home: each step is done when the thing itself is true, never when a button was pressed. */
const homeState = async ({ fresh = false } = {}) => {
  const system = fresh || !lastSystemCheck() ? await checkSystem() : lastSystemCheck();
  const claude = fresh || !lastClaudeStatus() ? await claudeStatus() : lastClaudeStatus();
  // the engine the member chose in Settings does the work; the other one is only looked at when it is the choice
  const engine = engineId();
  const codex = engine === "codex" ? (fresh || !lastCodexStatus() ? await codexStatus() : lastCodexStatus()) : lastCodexStatus();
  const ai = engine === "codex" ? codex : claude;
  const who = engineInfo(engine);
  const speech = transcriptionStatus();
  const styles = listStyles();
  const projects = await listProjects();
  const ready = styles.filter((s) => s.state === "ready");
  const steps = [
    { id: "tools", short: "tools", title: "Check your tools", done: system.ok, line: system.ok ? "Node.js, ffmpeg, uv and curl are ready." : `Missing: ${system.tools.filter((t) => !t.ok).map((t) => t.name).join(", ")}. The app installs them for you.` },
    {
      id: "claude",
      short: who.name,
      title: `Connect ${who.name}`,
      done: !!ai?.installed && !!ai?.loggedIn,
      line: !ai?.installed
        ? engine === "codex"
          ? `${who.product} is not on this computer yet. The app can install it.`
          : // said in full, because "Claude is missing" confuses someone who has the Claude desktop app open
            "Claude Code is not on this computer yet. It is the tool the Studio runs, and the Claude desktop app alone is not enough. The app installs it for you in about a minute."
        : ai.loggedIn
          ? `Your own ${who.product} is signed in.`
          : `Uses your own ${who.product} and your own ${who.plan}. You sign in with ${engine === "codex" ? "ChatGPT" : "Claude"}, not with us.`,
    },
    { id: "transcription", short: "transcription", title: "Set up transcription", done: speech.ready, line: speech.ready ? "Your voice-overs are timed word by word." : "Turns your voice-over into the time of every word. One download of about 1.5 GB." },
    {
      id: "style",
      short: "a style",
      title: "Install a style",
      done: ready.length > 0,
      line: ready.length ? `Ready: ${ready.map((s) => s.name).join(", ")}.` : "Pick the look of your videos. A style installs by itself in about 5 to 10 minutes.",
    },
    { id: "project", short: "first project", title: "Create your first project", done: projects.length > 0, line: "Start from a topic or from your own script." },
    { id: "edit", short: "first change", title: `Ask ${who.name} for your first change`, done: !!store.get("firstRequestAt"), line: `Say what you want in plain words. ${who.name} builds it and the preview updates.` },
    { id: "export", short: "first export", title: "Export a video", done: !!store.get("firstExportAt"), line: "A draft takes about a minute. The final is full size and full frame rate." },
  ];
  return { steps, doneCount: steps.filter((s) => s.done).length, system, claude, codex: codex || null, engine, engineName: who.name, ai: ai || { installed: false, loggedIn: false }, speech, styles: styles.map((s) => ({ id: s.id, name: s.name, state: s.state })), styleReady: ready.length > 0, projectCount: projects.length, recent: projects.slice(0, 4), signin: gate.status() };
};

// Styles the person pinned: they come first on the Styles page and in New project, the newest pin on top.
// Pinning only changes the order. A style that comes with the app is never removed from the app or from the
// computer; only a style the person made themselves can be (styles:remove).
const pinnedStyles = () => {
  const saved = store.get("pinnedStyles", []);
  return Array.isArray(saved) ? saved.filter((x) => typeof x === "string") : [];
};
const stylesWithPins = () => {
  const pins = pinnedStyles();
  // projects: how many were made in one of the person's own styles (it cannot be removed while there are any)
  return listStyles().map((s) => ({ ...s, pinned: pins.includes(s.id), pinRank: pins.indexOf(s.id), ...(s.source === "lab" ? { projects: projectIdsOfStyle(s.id).length } : null) }));
};

export const registerIpc = () => {
  const on = (channel, fn) =>
    ipcMain.handle(channel, async (_e, ...args) => {
      try {
        return { ok: true, value: await fn(...args) };
      } catch (err) {
        return { ok: false, error: String(err?.message || err) };
      }
    });

  setJobEmitter((job) => {
    broadcast("job", job);
    if (job.status !== "running") broadcast("state", { reason: job.kind });
  });
  setChatEmitter((e) => broadcast("chat", e));
  setPreviewEmitter((e) => broadcast("preview", e));
  setAfterRun((projectId) => syncPreviewVoice(projectId).catch(() => {}));
  setDecider(decideTool);
  setUpdateEmitter((u) => {
    broadcast("update", u);
    gate.updateChanged(u);
  });

  // app
  on("app:info", async () => ({
    version: app.getVersion(),
    platform: process.platform,
    projectsRoot: projectsRoot(),
    logPath: logPath(),
    theme: store.get("theme", "light"),
    mediaBase: (await startPreviewServer(), mediaBase()),
    community: COMMUNITY,
    group: GROUP_NAME,
    dev: !app.isPackaged,
    lab: labState().available, // Reverse Engineer Any Style is part of this build
  }));
  on("app:setTheme", (theme) => {
    const t = ["light", "dark", "system"].includes(theme) ? theme : "light";
    store.set("theme", t);
    nativeTheme.themeSource = t;
    gate.themeChanged();
    return t;
  });
  on("app:openExternal", (url) => {
    if (!/^https:\/\//i.test(String(url))) throw new Error("Only web links can be opened.");
    return shell.openExternal(url);
  });
  on("app:community", () => false); // there is no community page to open
  on("app:reveal", (p) => {
    if (!ours(p)) throw new Error("That file is outside the app's folders.");
    shell.showItemInFolder(path.resolve(p));
    return true;
  });
  on("app:openPath", async (p) => {
    if (!ours(p)) throw new Error("That file is outside the app's folders.");
    const err = await shell.openPath(path.resolve(p));
    if (err) throw new Error(err);
    return true;
  });
  on("app:pickFiles", async ({ kind = "any" } = {}) => {
    const win = BrowserWindow.getFocusedWindow();
    const filters =
      kind === "audio"
        ? [{ name: "Audio", extensions: ["wav", "mp3", "m4a", "aac", "flac", "ogg", "aiff"] }]
        : kind === "image"
          ? [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif", "avif", "heic"] }]
          : [{ name: "All files", extensions: ["*"] }];
    const r = await dialog.showOpenDialog(win, { properties: ["openFile", "multiSelections"], filters });
    return r.canceled ? [] : r.filePaths.map(describeFile);
  });
  on("app:describeFiles", (paths = []) => paths.filter((p) => typeof p === "string" && fs.existsSync(p)).slice(0, 20).map(describeFile));
  // a picture pasted from the clipboard has no file yet: keep it in the app's own folder until it is sent
  on("app:savePasted", ({ name, data }) => {
    const dir = userData("pasted");
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(name || "pasted.png").replace(/[^a-zA-Z0-9._-]/g, "_").slice(-60) || "pasted.png";
    const file = path.join(dir, `${Date.now()}-${safe}`);
    const bytes = Buffer.from(String(data || ""), "base64");
    if (!bytes.length || bytes.length > 40e6) throw new Error("That picture could not be read.");
    fs.writeFileSync(file, bytes);
    return describeFile(file);
  });
  // the microphone, for recording a voice-over in the message box. On a Mac the system asks the person once.
  on("app:micAccess", async () => {
    if (!app.isPackaged && process.env.RAS_FAKE_MIC) return true; // tests record a stand-in microphone
    if (process.platform !== "darwin") return true;
    const now = systemPreferences.getMediaAccessStatus("microphone");
    if (now === "granted") return true;
    if (now === "not-determined") return systemPreferences.askForMediaAccess("microphone").catch(() => false);
    return false;
  });
  // a recording made in the message box: kept in the app's own folder until it is sent, as a WAV the kits' voice
  // tools read (the browser part of the app records WebM; ffmpeg turns it into WAV, mono, 48 kHz)
  on("app:saveRecording", async ({ data, type } = {}) => {
    const bytes = Buffer.from(String(data || ""), "base64");
    if (bytes.length < 800) throw new Error("The recording is empty. Check the microphone and try again.");
    if (bytes.length > 300e6) throw new Error("That recording is too long to keep. Record it in shorter takes.");
    const dir = userData("pasted");
    fs.mkdirSync(dir, { recursive: true });
    const d = new Date();
    const two = (n) => String(n).padStart(2, "0");
    const base = path.join(dir, `voice-over-${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`);
    const raw = `${base}.${/mp4/.test(String(type)) ? "m4a" : "webm"}`;
    fs.writeFileSync(raw, bytes);
    const ffmpeg = which("ffmpeg");
    if (!ffmpeg) return describeFile(raw); // without ffmpeg the recording stays as it was recorded
    const wav = `${base}.wav`;
    const code = await new Promise((resolve) => {
      const c = spawn(ffmpeg, ["-v", "error", "-y", "-i", raw, "-ac", "1", "-ar", "48000", "-c:a", "pcm_s16le", wav], { env: childEnv(), windowsHide: true, stdio: "ignore" });
      c.on("close", resolve);
      c.on("error", () => resolve(-1));
    });
    if (code !== 0 || !fs.existsSync(wav)) return describeFile(raw);
    fs.rmSync(raw, { force: true });
    return describeFile(wav);
  });
  on("settings:get", () => ({ theme: store.get("theme", "light"), presence: store.get("presence", true) !== false, claudeModel: store.get("claudeModel", ""), claudeEffort: store.get("claudeEffort", ""), engine: engineId(), codexModel: store.get("codexModel", ""), codexEffort: store.get("codexEffort", ""), nickname: store.get("nickname", "") }));
  on("settings:set", (patch = {}) => {
    if ("claudeModel" in patch) store.set("claudeModel", String(patch.claudeModel || "").slice(0, 80));
    if ("claudeEffort" in patch) store.set("claudeEffort", ["low", "medium", "high", "xhigh", "max"].includes(patch.claudeEffort) ? patch.claudeEffort : "");
    if ("codexModel" in patch) store.set("codexModel", String(patch.codexModel || "").slice(0, 80));
    if ("codexEffort" in patch) store.set("codexEffort", ["low", "medium", "high", "xhigh"].includes(patch.codexEffort) ? patch.codexEffort : "");
    if ("engine" in patch) setEngine(patch.engine);
    // the name the app greets the person by; the sign-in service's own name is never changed
    if ("nickname" in patch) store.set("nickname", String(patch.nickname || "").replace(/\s+/g, " ").trim().slice(0, 40));
    return true;
  });

  // home
  on("home:state", (opts) => homeState(opts));

  // system
  on("system:check", () => checkSystem());
  on("system:install", (id) => installTool(id));
  on("system:report", () => systemReport());

  // the stand-in for the sign-in the app this was built on had
  on("signin:status", () => gate.status());
  on("signin:signOut", () => gate.signOut());
  on("signin:setPresence", (on_) => gate.setPresence(!!on_));

  // claude
  on("claude:status", () => claudeStatus());
  on("claude:login", () => claudeLogin());
  on("claude:loginTerminal", () => claudeLoginInTerminal());
  on("claude:install", () => installClaude());
  on("usage:summary", (days) => usageSummary(days));

  // codex (the member's own OpenAI Codex, the second engine)
  on("codex:status", () => codexStatus());
  on("codex:login", () => codexLogin());
  on("codex:loginTerminal", () => codexLoginInTerminal());
  on("codex:install", () => installCodex());

  // transcription
  on("transcription:status", () => transcriptionStatus());
  on("transcription:setup", () => setupTranscription());

  // styles
  on("styles:list", () => stylesWithPins());
  on("styles:pin", (id, on_ = true) => {
    const sid = String(id || "");
    if (!listStyles().some((s) => s.id === sid)) throw new Error("That style is not in the app.");
    const rest = pinnedStyles().filter((x) => x !== sid);
    store.set("pinnedStyles", on_ ? [sid, ...rest].slice(0, 24) : rest);
    return stylesWithPins();
  });
  // one of the person's own styles, to the Trash. Never a style of the app, never one a project was made in.
  // styles:removal says what would happen, for the question the person is asked first; styles:remove does it,
  // told what that question said (`goes`): when that is no longer what would happen, it asks again and moves nothing.
  const removalAnswer = (plan) => (plan.ok ? { ok: true, name: plan.name, folder: plan.folder, goes: !!plan.workspace, kept: plan.kept } : { ok: false, code: plan.code, reason: plan.reason, projects: plan.projects || 0 });
  on("styles:removal", async (id) => removalAnswer(await ownStyleRemoval(String(id || ""), { projects: projectIdsOfStyle(String(id || "")).length })));
  on("styles:remove", async (id, goes = null) => {
    const sid = String(id || "");
    const done = await removeOwnStyle(sid, { projects: projectIdsOfStyle(sid).length, expect: typeof goes === "boolean" ? goes : null });
    if (!done.removed) return { removed: false, changed: true, plan: removalAnswer(done.plan) };
    store.set("pinnedStyles", pinnedStyles().filter((x) => x !== sid));
    forgetFilms(sid);
    return { ...done, styles: stylesWithPins() };
  });
  on("styles:install", (id) => installStyle(id));
  on("styles:check", (id) => checkStyle(id));

  // projects
  on("projects:list", () => listProjects());
  on("projects:create", (input) => createProject(input));
  on("projects:details", (id) => {
    noteProject(String(id)); // this is how the app knows which project its own settings panel is for (kov.js)
    return projectDetails(id);
  });
  on("projects:setAi", (id, engine, choice = {}) => (getLab(String(id)) ? setLabAi : setProjectAi)(String(id), engine === "codex" ? "codex" : "claude", choice));
  on("projects:rename", (id, title) => updateProject(id, { title: String(title || "").trim().slice(0, 80) || "Untitled film" }));
  on("projects:remove", async (id) => {
    // Windows will not delete a file this app still has open, so everything holding the project is let go of
    // first: its preview, its agent and its jobs (remove.js says what happens after that).
    await releaseProject(id, { closePreview, stopMessage });
    forgetProjectRules(id);
    forgetProject(id);
    return removeProject(id);
  });
  on("projects:importable", (styleId) => importableFilms(styleId));
  on("projects:import", (input) => importProject(input));
  on("renders:list", () => allRenders());
  // one frame of a rendered video, as its picture (made the first time it is asked for)
  on("renders:poster", (file) => posterOf(String(file || "")));

  // chat
  on("chat:history", (id) => chatHistory(id));
  on("chat:send", (input) => {
    sendMessage(input).catch((err) => broadcast("chat", { projectId: input?.projectId, op: "error", error: String(err.message || err) }));
    return true;
  });
  on("chat:stop", (id) => stopMessage(id));
  on("chat:sendNow", ({ projectId, itemId } = {}) => sendNow(String(projectId), String(itemId)));
  on("chat:approve", (input) => approveCost(input));
  on("chat:decline", (input) => declineCost(input));
  on("chat:helpers", (input) => answerHelpers(input));
  on("chat:keepRule", (input) => keepRule(input));
  on("chat:dismissRule", (input) => dismissRule(input));

  // reverse engineer any style (the Style Lab: see lab.js)
  on("lab:state", () => labState());
  on("lab:list", () => listLabs());
  on("lab:create", (input) => createLab(input));
  on("lab:addVideos", (input) => addLabVideos(input));
  on("lab:details", (id) => labDetails(String(id)));
  on("lab:file", (input) => readLabFile(input));
  on("lab:remove", (id) => {
    forgetProjectRules(String(id));
    return removeLab(String(id));
  });
  // Approve and continue on a step that waits for the person: recorded by the kit's tool, then the AI is told
  on("lab:gate", async (input = {}) => {
    const text = await approveGate(input);
    sendMessage({ projectId: input.id, text, files: [] }).catch((err) => broadcast("chat", { projectId: input.id, op: "error", error: String(err.message || err) }));
    return true;
  });
  // The person's choice after the AI has looked (a montage, or scene by scene): recorded, then the AI is told
  on("lab:first", async (input = {}) => {
    const text = await chooseFirst(input);
    sendAtOnce({ projectId: input.id, text, files: [] }).catch((err) => broadcast("chat", { projectId: input.id, op: "error", error: String(err.message || err) }));
    return true;
  });
  // The person's answer to the AI's question about a spoken voice: recorded, then the AI is told
  on("lab:voice", async (input = {}) => {
    const text = await chooseVoice(input);
    sendAtOnce({ projectId: input.id, text, files: [] }).catch((err) => broadcast("chat", { projectId: input.id, op: "error", error: String(err.message || err) }));
    return true;
  });
  on("lab:install", (id) => installLabStyle(String(id)));
  on("lab:pickVideos", async () => {
    const r = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow(), { properties: ["openFile", "multiSelections"], filters: [{ name: "Videos", extensions: ["mp4", "mov", "webm", "mkv", "m4v"] }] });
    return r.canceled ? [] : r.filePaths.map(describeFile);
  });

  // memory
  on("memory:list", () => listRules());
  on("memory:add", (input) => addRule({ ...input, source: "you" }));
  on("memory:update", (id, patch) => updateRule(String(id), patch));

  // KovStudio's own settings: the welcome, what Claude may do by itself, and where finished videos go
  on("kov:get", () => kovGet());
  on("kov:set", (patch) => kovSet(patch));
  on("kov:current", () => currentProject());
  // the shape matters to the panel: a Short's thumbnail is tall, a YouTube video's is wide
  on("kov:project", (id) => ({ ...projectSettings(String(id)), kind: getProject(String(id))?.kind || "" }));
  on("kov:setProject", (id, patch) => ({ ...setProjectSettings(String(id), patch), kind: getProject(String(id))?.kind || "" }));
  // a designed thumbnail with the title on it, in the shape this project's videos are (thumbnail.js)
  on("kov:thumbnail", async (input = {}) => {
    const made = await makeThumbnail({
      projectId: String(input.projectId || ""),
      title: String(input.title || "").slice(0, 120),
      kicker: String(input.kicker || "").slice(0, 40),
      place: String(input.place || "auto"),
      emphasis: String(input.emphasis || "").slice(0, 40),
      accent: String(input.accent || "").slice(0, 9),
    });
    // named after the project, so a folder of finished videos does not fill up with "thumbnail.png"
    const name = (getProject(String(input.projectId))?.title || "video").trim();
    const copiedTo = deliver(input.projectId, made.path, `${name} thumbnail.png`);
    return { ...made, copiedTo, url: fileUrl(made.path) + `&v=${Date.now()}` };
  });
  // Another video in the same series: same style, same shape, same settings, its own chat and its own folder.
  // This is how a series is made here — one video per project, so no preview or conversation is ever shared.
  on("kov:newInSeries", async (id, title) => {
    const from = getProject(String(id));
    if (!from) throw new Error("This project no longer exists.");
    const mine = projectSettings(String(id));
    const made = await createProject({ title: String(title || "").trim().slice(0, 80) || `${from.title} 2`, styleId: from.styleId, kind: from.kind });
    setProjectSettings(made.id, {
      series: mine.series || from.title,
      exportDir: mine.exportDir,
      ...(mine.own?.autonomy ? { autonomy: mine.own.autonomy } : {}),
    });
    log(`kov: ${made.title} was started in the series "${mine.series || from.title}"`);
    return { id: made.id, title: made.title };
  });
  // the folder every style and every film lives in (kov.js says what moving it does, and does not do)
  on("kov:folder", () => projectsFolder());
  on("kov:setFolder", (dir) => {
    // mid-render the app would be reading from two folders at once, so this waits until nothing is at work
    if (anyAgentRunning() || anyRunning()) throw new Error("Something is still working. Let it finish, then move the folder.");
    return setProjectsFolder(dir);
  });
  on("kov:pickFolder", async (title) => {
    const r = await dialog.showOpenDialog({ title: String(title || "Choose a folder"), properties: ["openDirectory", "createDirectory"] });
    return r.canceled || !r.filePaths?.length ? "" : r.filePaths[0];
  });
  on("memory:remove", (id) => removeRule(String(id)));

  // connectors
  on("connectors:list", (opts) => listConnectors(opts));
  on("connectors:set", (name, on_) => setConnector(String(name), !!on_));
  on("chat:clear", (id) => clearChat(id));

  // preview and export
  on("preview:open", (id) => openPreview(id));
  on("preview:close", (id) => closePreview(id));
  on("preview:timeline", (id) => previewTimeline(id));
  on("export:start", (input) => exportVideo(input));

  // a snapshot of the frame on screen: saved with the project's attached files, ready to send to the chat
  ipcMain.handle("preview:snapshot", async (e, { projectId, rect, time } = {}) => {
    try {
      const project = getProject(projectId);
      const win = BrowserWindow.fromWebContents(e.sender);
      if (!project || !win || !rect) throw new Error("The frame could not be captured.");
      const img = await win.webContents.capturePage({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
      if (img.isEmpty()) throw new Error("The frame could not be captured.");
      const dir = projectPaths(project).inbox;
      fs.mkdirSync(dir, { recursive: true });
      const stamp = Number(time || 0).toFixed(1).replace(".", "-");
      let file = path.join(dir, `frame-at-${stamp}s.png`);
      for (let n = 2; fs.existsSync(file); n++) file = path.join(dir, `frame-at-${stamp}s-${n}.png`);
      fs.writeFileSync(file, img.toPNG());
      return { ok: true, value: describeFile(file) };
    } catch (err) {
      return { ok: false, error: String(err?.message || err) };
    }
  });

  // updates of the app itself
  on("update:state", () => updateState());
  on("update:check", () => checkForUpdate({ manual: true }));
  on("update:start", () => startUpdate());
  on("update:dismiss", () => dismissUpdate());
  on("update:seen", () => updateSeen());

  // jobs
  on("jobs:list", () => listJobs());
  on("jobs:cancel", (id) => cancelJob(id));
};
