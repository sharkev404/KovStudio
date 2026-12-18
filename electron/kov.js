// KovStudio's own settings: the ones this app keeps for itself.
// Kept in one bucket in the store ("kov"), so the other modules are untouched.
//
//   onboarded      the welcome has been answered
//   autonomy       what Claude may do without asking, per action (see ACTIONS)
//   projects       per-project overrides: { [projectId]: { autonomy, exportDir, ... } }
//   exportRoot     where finished videos are copied when a project has no folder of its own
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { log } from "./log.js";
import { defaultProjectsRoot, projectsRoot, setProjectsRoot, userData } from "./paths.js";
import { store } from "./store.js";

/** Every action the person can hand over to Claude, with what it means and what it may cost. */
export const ACTIONS = {
  "voice.generate": {
    label: "Generate a voice-over",
    detail: "Makes the narration with a connected voice service. Spends your credits there.",
    costs: true,
    levels: ["ask", "auto"],
  },
  "music.generate": {
    label: "Generate music",
    detail: "Makes a music bed with a connected service. Spends your credits there.",
    costs: true,
    levels: ["ask", "auto"],
  },
  "image.generate": {
    label: "Generate pictures",
    detail: "Makes images with a connected service. Spends your credits there.",
    costs: true,
    levels: ["ask", "auto"],
  },
  "render.draft": {
    label: "Render a draft",
    detail: "A small, fast video to check the motion and the cuts. Costs only time.",
    costs: false,
    levels: ["ask", "auto"],
  },
  "render.final": {
    label: "Render the final video",
    detail: "Full size and frame rate. Can take 30 to 60 minutes.",
    costs: false,
    levels: ["ask", "auto"],
  },
  helpers: {
    label: "Use helper agents",
    detail: "Several Claudes working side by side on a long video. Uses your plan faster.",
    costs: false,
    levels: ["ask", "auto"],
  },
};

const DEFAULTS = {
  onboarded: false,
  name: "",
  autonomy: {
    "voice.generate": "ask",
    "music.generate": "ask",
    "image.generate": "ask",
    "render.draft": "auto",
    "render.final": "ask",
    helpers: "ask",
  },
  exportRoot: path.join(os.homedir(), "Videos", "KovStudio"),
  exportParts: { thumbnail: true, captions: true, description: true, sheets: false },
  projects: {},
};

const read = () => {
  const saved = store.get("kov", null);
  if (!saved || typeof saved !== "object") return { ...DEFAULTS };
  return { ...DEFAULTS, ...saved, autonomy: { ...DEFAULTS.autonomy, ...(saved.autonomy || {}) }, exportParts: { ...DEFAULTS.exportParts, ...(saved.exportParts || {}) }, projects: saved.projects || {} };
};

export const kovGet = () => ({ ...read(), actions: ACTIONS });

export const kovSet = (patch = {}) => {
  const now = read();
  const next = { ...now };
  if ("onboarded" in patch) next.onboarded = !!patch.onboarded;
  if ("name" in patch) next.name = String(patch.name || "").replace(/\s+/g, " ").trim().slice(0, 40);
  if (patch.autonomy && typeof patch.autonomy === "object") {
    next.autonomy = { ...now.autonomy };
    for (const [k, v] of Object.entries(patch.autonomy)) if (ACTIONS[k] && ACTIONS[k].levels.includes(v)) next.autonomy[k] = v;
  }
  if ("exportRoot" in patch) next.exportRoot = String(patch.exportRoot || "").slice(0, 400);
  if (patch.exportParts && typeof patch.exportParts === "object") next.exportParts = { ...now.exportParts, ...patch.exportParts };
  store.set("kov", next);
  return { ...next, actions: ACTIONS };
};

// ── where the films live ──────────────────────────────────────────────────────────────────────────────────
// Every style's workspace is worked out from one folder, so moving it changes where the whole app looks. The
// files already there are never touched or copied: what was in the old folder stays on disk, and choosing it
// again brings all of it back. That is said plainly in Settings, because a person who expects a move and gets
// a redirect would think the app had lost their work.

const styleFoldersIn = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith(".")).length;
  } catch {
    return 0;
  }
};

export const projectsFolder = () => {
  const here = projectsRoot();
  return { path: here, isDefault: !store.get("projectsRoot", ""), fallback: defaultProjectsRoot(), styles: styleFoldersIn(here) };
};

/** @param {string} dir a folder, or "" to go back to the one the app picks itself. */
export const setProjectsFolder = (dir) => {
  const want = String(dir || "").trim();
  if (!want) {
    store.set("projectsRoot", "");
    setProjectsRoot(null);
    log(`projects folder: back to ${defaultProjectsRoot()}`);
    return projectsFolder();
  }
  const full = path.resolve(want);
  if (!path.isAbsolute(full)) throw new Error("That is not a full path to a folder.");
  // the app's own data folder holds the settings and the logs; films in there would be deleted with the app
  const data = path.resolve(userData());
  if (full === data || full.startsWith(data + path.sep)) throw new Error("That folder belongs to the app itself. Choose another one.");
  const home = path.resolve(os.homedir());
  if (full === home || full === path.parse(full).root) throw new Error("Choose a folder of its own, not your whole user folder or a whole drive.");
  fs.mkdirSync(full, { recursive: true });
  store.set("projectsRoot", full);
  setProjectsRoot(full);
  log(`projects folder: ${full} (chosen in Settings)`);
  return projectsFolder();
};

/**
 * Which project the person is looking at.
 * The interface does not say so directly, but it asks about a project the moment it opens one, so the app
 * notes the id as those questions come in. It is only used to open that project's own settings.
 */
let looking = "";
export const noteProject = (id) => {
  if (id && typeof id === "string") looking = id;
};
export const currentProject = () => looking;

/** One project's own settings, falling back to the global ones. */
export const projectSettings = (projectId) => {
  const all = read();
  const own = all.projects[projectId] || {};
  return {
    autonomy: { ...all.autonomy, ...(own.autonomy || {}) },
    exportDir: own.exportDir || "",
    exportParts: { ...all.exportParts, ...(own.exportParts || {}) },
    series: own.series || "",
    own, // what is set on the project itself, so the interface can show "same as global"
  };
};

/** Every project in the same series, by id. */
export const projectsInSeries = (series) => {
  if (!series) return [];
  const all = read();
  return Object.entries(all.projects)
    .filter(([, own]) => (own.series || "").toLowerCase() === series.toLowerCase())
    .map(([id]) => id);
};

export const setProjectSettings = (projectId, patch = {}) => {
  if (!projectId) throw new Error("Which project?");
  const all = read();
  const own = { ...(all.projects[projectId] || {}) };
  if (patch.autonomy && typeof patch.autonomy === "object") {
    own.autonomy = { ...(own.autonomy || {}) };
    for (const [k, v] of Object.entries(patch.autonomy)) {
      if (!ACTIONS[k]) continue;
      if (v === null || v === "inherit") delete own.autonomy[k];
      else if (ACTIONS[k].levels.includes(v)) own.autonomy[k] = v;
    }
  }
  if ("exportDir" in patch) {
    const dir = String(patch.exportDir || "").trim();
    if (dir) {
      try {
        fs.mkdirSync(dir, { recursive: true });
      } catch (err) {
        throw new Error(`That folder cannot be used: ${err.message}`);
      }
    }
    own.exportDir = dir;
  }
  if (patch.exportParts && typeof patch.exportParts === "object") own.exportParts = { ...(own.exportParts || {}), ...patch.exportParts };
  if ("series" in patch) own.series = String(patch.series || "").replace(/\s+/g, " ").trim().slice(0, 60);
  store.set("kov", { ...all, projects: { ...all.projects, [projectId]: own } });
  log(`kov: settings saved for project ${projectId}`);
  return projectSettings(projectId);
};

export const forgetProject = (projectId) => {
  const all = read();
  if (!all.projects[projectId]) return true;
  const projects = { ...all.projects };
  delete projects[projectId];
  store.set("kov", { ...all, projects });
  return true;
};

/**
 * Copy a finished video out of the kit's own folder and into the one the person chose: this project's own, or
 * the one for everything. The kit's copy stays where it is, so nothing in the film's folder changes.
 * Returns where it was put, or null if it could not be (which is never worth failing an export over).
 */
export const deliver = (projectId, file, as = "") => {
  const dir = projectSettings(projectId).exportDir || read().exportRoot;
  if (!dir || !file || !fs.existsSync(file)) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, as ? as.replace(/[\\/:*?"<>|]/g, "-").slice(0, 120) : path.basename(file));
    fs.copyFileSync(file, dest);
    log(`kov: the finished video was copied to ${dest}`);
    return dest;
  } catch (err) {
    log(`kov: the finished video could not be copied to ${dir} (${err.message})`);
    return null;
  }
};

/**
 * May Claude do this without asking, in this project?
 * "auto" means the person handed it over; "ask" means the cost card or the question still comes.
 */
export const mayDoWithoutAsking = (projectId, action) => projectSettings(projectId).autonomy[action] === "auto";

/** The line the agent is told about what it may do by itself here. */
export const autonomyNotes = (projectId) => {
  const { autonomy } = projectSettings(projectId);
  const auto = Object.keys(ACTIONS).filter((k) => autonomy[k] === "auto");
  const ask = Object.keys(ACTIONS).filter((k) => autonomy[k] !== "auto");
  const lines = [];
  if (auto.length) {
    const paid = auto.filter((k) => ACTIONS[k].costs);
    lines.push(
      `Handed over in this project: ${auto.map((k) => ACTIONS[k].label.toLowerCase()).join(", ")}. ` +
        `Do these when the step calls for them. Say in one line what you are about to do, do it, and carry on without stopping. ` +
        (paid.length
          ? `For these, do NOT end your message with a cost card and do NOT wait: find the cost as usual, say it in one line, make it, and report what it actually cost afterwards. The app lets the call through. ` +
            `If a single one would cost far more than such a step normally does, stop and ask anyway. `
          : "") +
        `This is the person's standing decision for this project only; it widens to nothing else, and everything not listed here still needs their yes.`,
    );
  }
  if (ask.length) lines.push(`What still needs their yes here: ${ask.map((k) => ACTIONS[k].label.toLowerCase()).join(", ")}. Ask as you normally would.`);

  // a video that belongs to a series is one of several: it should look and sound like its neighbours
  const series = projectSettings(projectId).series;
  if (series)
    lines.push(
      `This video belongs to the series "${series}". Others in it already exist, each with its own chat and its own folder. ` +
        `Keep it recognisably one of them: the same voice, the same pace, the same way of opening and ending, the same look. ` +
        `Where the person has not said otherwise, follow what the series already does rather than starting a new idea.`,
    );
  return lines;
};
