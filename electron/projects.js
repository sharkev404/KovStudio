// Projects. A project is one film (or video, or graphic: each kit has its own word) inside a style's workspace.
// The app keeps only the list (titles, dates, the Claude conversation each belongs to) in its state file.
// Everything about the film itself (where it lives, its script, stills and renders) is asked from the style's
// kit through its bridge, and remembered for a few seconds so lists stay quick.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fromWorkspace } from "./bridge.js";
import { log } from "./log.js";
import { userData } from "./paths.js";
import { removePath } from "./remove.js";
import { store } from "./store.js";
import { getStyle, studio, styleState, whileUsingStyle, workspaceOf } from "./styles.js";
import { safeFolderName } from "./win.js";

const all = () => store.get("projects", []);
const saveAll = (list) => store.set("projects", list);

export const getProject = (id) => all().find((p) => p.id === id) || null;
/** The ids of the projects made in a style. */
export const projectIdsOfStyle = (styleId) => all().filter((p) => p.styleId === styleId).map((p) => p.id);

// ── what the kits say about their films ───────────────────────────────────────────────────────────────────────
const KEEP_MS = 20000;
const known = new Map(); // styleId → { at, films: Map(film → info), pending }

/** Forget what we know about a style's films (after Claude worked, an export, a new or removed film). */
export const forgetFilms = (styleId) => {
  const k = known.get(styleId);
  if (k) k.at = 0;
};

const filmsOf = async (styleId, { fresh = false } = {}) => {
  const style = getStyle(styleId);
  if (!style || styleState(style).state !== "ready") return new Map();
  const k = known.get(styleId);
  if (k?.pending) return k.pending;
  if (k && !fresh && Date.now() - k.at < KEEP_MS) return k.films;
  const pending = (async () => {
    const r = await studio(style, ["info", "--all"]);
    const films = r.ok && Array.isArray(r.data?.films) ? new Map(r.data.films.map((f) => [f.film, f])) : k?.films || new Map();
    if (!r.ok) log(`projects: could not read the films of ${styleId}: ${r.error}`);
    known.set(styleId, { at: r.ok ? Date.now() : 0, films, pending: null });
    return films;
  })();
  known.set(styleId, { at: k?.at || 0, films: k?.films || new Map(), pending });
  return pending;
};

/** What the kit last said about a project's film, without asking again (may be null). */
const lastInfo = (p) => known.get(p.styleId)?.films.get(p.film) || null;

/** Full paths of a project's places. Uses what the kit last said; before that, the usual defaults. */
export const projectPaths = (p) => {
  const style = getStyle(p.styleId);
  const ws = workspaceOf(style);
  const info = lastInfo(p);
  return {
    style,
    workspace: ws,
    film: fromWorkspace(ws, info?.dir) || ws,
    out: fromWorkspace(ws, info?.outDir) || ws,
    inbox: fromWorkspace(ws, info?.inbox || `inbox/${p.film}`),
    info,
  };
};

const rendersOf = (p, info, ws) =>
  (info?.renders || [])
    .map((r) => {
      const file = fromWorkspace(ws, r.path);
      if (!file) return null;
      let sizeMb = r.sizeMb ?? null;
      if (sizeMb == null) {
        try {
          sizeMb = Math.round((fs.statSync(file).size / 1e6) * 10) / 10;
        } catch {}
      }
      return { projectId: p.id, projectTitle: p.title, name: path.basename(file), path: file, kind: r.kind === "draft" ? "draft" : "final", voiced: !!r.voiced, sizeMb, at: r.at || 0, duration: r.seconds ?? null, lufs: r.lufs ?? null, peak: r.peak ?? null };
    })
    .filter(Boolean)
    .sort((a, b) => b.at - a.at);

const decorate = (p, info) => {
  const style = getStyle(p.styleId);
  const ws = workspaceOf(style);
  const renders = rendersOf(p, info, ws);
  return {
    ...p,
    exists: !!info?.exists,
    styleName: style?.name || p.styleId,
    noun: style?.noun || "film",
    kind: info?.kind || p.kind || null,
    width: info?.width || 1920,
    height: info?.height || 1080,
    fps: info?.fps || 30,
    folder: fromWorkspace(ws, info?.dir),
    outFolder: fromWorkspace(ws, info?.outDir),
    hasVoice: !!info?.hasVoice,
    timing: info?.timing === "voice" ? "voice" : "estimate",
    cover: fromWorkspace(ws, info?.cover),
    renderCount: renders.filter((r) => r.kind === "final").length,
    lastRender: renders[0] || null,
  };
};

export const listProjects = async () => {
  const list = all();
  const styles = [...new Set(list.map((p) => p.styleId))];
  const films = new Map(await Promise.all(styles.map(async (id) => [id, await filmsOf(id)])));
  return list.map((p) => decorate(p, films.get(p.styleId)?.get(p.film))).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
};

/** How many projects there are, without asking any kit. */
export const projectCount = () => all().length;

/**
 * The model and effort this project uses with one engine ("" = whatever Settings says).
 * Only what is given changes: choosing an effort never touches the model, and the other way round.
 */
export const setProjectAi = (id, engine, choice = {}) => {
  const p = getProject(id);
  if (!p) return null;
  const now = { model: "", effort: "", ...(p.ai?.[engine] || {}) };
  if ("model" in choice) now.model = String(choice.model || "").slice(0, 80);
  if ("effort" in choice) now.effort = String(choice.effort || "").slice(0, 12);
  return updateProject(id, { ai: { ...(p.ai || {}), [engine]: now } })?.ai?.[engine] || now;
};

export const updateProject = (id, patch) => {
  const list = all();
  const i = list.findIndex((p) => p.id === id);
  if (i < 0) return null;
  list[i] = { ...list[i], ...patch, updatedAt: Date.now() };
  saveAll(list);
  return list[i];
};

const slugFor = (title, taken) => {
  let base = String(title)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/, "");
  if (!base || !/^[a-z]/.test(base)) base = `film-${base}`.replace(/-+$/, "");
  base = safeFolderName(base); // "con", "nul", "aux" … cannot be folder names on Windows
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
};

/** Create a film from the style's starter. Takes a few seconds (the kit builds what the film needs). */
export const createProject = async ({ title, styleId, kind }) => {
  const style = getStyle(styleId);
  if (!style) throw new Error("Unknown style.");
  if (styleState(style).state !== "ready") throw new Error(`Install the ${style.name} style first.`);
  const clean = String(title || "").trim().slice(0, 80) || `Untitled ${style.noun || "film"}`;
  const kinds = style.kinds || [];
  const chosen = kinds.find((k) => k.id === kind) || kinds[0] || null;
  // from the kit writing the film to the project being noted, the style is in use: it is not removed meanwhile
  return whileUsingStyle(styleId, async () => {
    const films = await filmsOf(styleId, { fresh: true });
    const film = slugFor(clean, new Set([...films.keys(), ...all().filter((p) => p.styleId === styleId).map((p) => p.film), "index"]));
    const made = await studio(style, ["new", film, "--title", clean, ...(chosen ? ["--kind", chosen.id] : [])]);
    if (!made.ok || made.data?.film !== film) throw new Error(`The ${style.noun || "film"} could not be created. ${made.error || ""}`.trim());
    const p = { id: randomUUID(), title: clean, styleId, film, kind: chosen?.id || null, createdAt: Date.now(), updatedAt: Date.now(), sessionId: null, requests: 0 };
    saveAll([...all(), p]);
    log(`project created: ${styleId}/${film}`);
    const fresh = await filmsOf(styleId, { fresh: true });
    return decorate(p, fresh.get(film));
  });
};

/** Films that already exist in a style's workspace and are not projects yet (the kit's examples, or films made in Claude Code). */
export const importableFilms = async (styleId) => {
  const films = await filmsOf(styleId, { fresh: true });
  const have = new Set(all().filter((p) => p.styleId === styleId).map((p) => p.film));
  return [...films.values()].filter((f) => f.exists !== false && !have.has(f.film)).map((f) => ({ film: f.film, title: f.title || f.film, builtIn: !!f.builtIn, kind: f.kind || null }));
};

export const importProject = async ({ styleId, film, title }) => {
  const style = getStyle(styleId);
  if (!style) throw new Error("Unknown style.");
  return whileUsingStyle(styleId, async () => {
    const films = await filmsOf(styleId, { fresh: true });
    const info = films.get(film);
    if (!info) throw new Error("That film is not in the workspace.");
    const p = { id: randomUUID(), title: title || info.title || film, styleId, film, kind: info.kind || null, createdAt: Date.now(), updatedAt: Date.now(), sessionId: null, requests: 0 };
    saveAll([...all(), p]);
    return decorate(p, info);
  });
};

/**
 * Remove a project. Its film and renders go to the recycle bin, where they can be put back.
 * If the files cannot be deleted — something still has one open — this throws and the project stays, so the
 * person is never left with an entry pointing at files that are still there.
 */
export const removeProject = async (id, { keepFiles = false } = {}) => {
  const p = getProject(id);
  if (!p) return false;
  const style = getStyle(p.styleId);
  if (!keepFiles && style && styleState(style).state === "ready") {
    const ws = workspaceOf(style);
    const r = await studio(style, ["remove", p.film]);
    if (r.ok && r.data?.removed) {
      // what the kit left behind goes through remove.js: the recycle bin first, then a plain delete, then the
      // same with administrator rights. A file another program still holds stops the delete and says so.
      const stuck = [];
      for (const rel of r.data.paths || []) {
        const target = fromWorkspace(ws, rel);
        if (!target || target === ws || !fs.existsSync(target)) continue;
        const done = await removePath(target);
        if (!done.ok) {
          log(`project: ${p.film} could not be deleted (${done.how}): ${done.error}`);
          stuck.push(done.error);
        }
      }
      // the project itself is kept, so nothing is lost: the person can close what holds it and try again
      if (stuck.length) throw new Error(stuck[0]);
    } else if (!r.ok) log(`project: the kit could not remove ${p.film}: ${r.error}`);
  }
  saveAll(all().filter((x) => x.id !== id));
  fs.rmSync(userData("chats", `${id}.json`), { force: true });
  forgetFilms(p.styleId);
  log(`project removed: ${p.styleId}/${p.film}`);
  return true;
};

/** Ask the kit about one film now (after Claude worked or an export finished) and remember the answer. */
export const refreshProject = async (id) => {
  const p = getProject(id);
  if (!p) return null;
  const style = getStyle(p.styleId);
  if (!style || styleState(style).state !== "ready") return null;
  const r = await studio(style, ["info", p.film]);
  if (!r.ok || !r.data) return lastInfo(p);
  const k = known.get(p.styleId) || { at: 0, films: new Map(), pending: null };
  k.films.set(p.film, r.data);
  known.set(p.styleId, k);
  return r.data;
};

/** What the editor's side panel shows about a film. */
export const projectDetails = async (id) => {
  const p = getProject(id);
  if (!p) return null;
  const info = await refreshProject(id);
  const ws = workspaceOf(getStyle(p.styleId));
  const d = decorate(p, info);
  const files = (info?.files || []).map((f) => ({ label: f.label, path: fromWorkspace(ws, f.path) })).filter((f) => f.path && fs.existsSync(f.path));
  return {
    ...d,
    script: info?.script || "",
    words: info?.words || 0,
    seconds: info?.seconds || 0,
    stills: (info?.stills || []).map((s) => ({ path: fromWorkspace(ws, s.path), at: s.at || 0 })).filter((s) => s.path),
    renders: rendersOf(p, info, ws),
    files,
    credits: files.find((f) => /credit/i.test(f.label))?.path || null,
  };
};

/** Renders of one project, from what the kit last said. */
export const projectRenders = (p) => rendersOf(p, lastInfo(p), workspaceOf(getStyle(p.styleId)));

export const allRenders = async () => {
  const list = all();
  const styles = [...new Set(list.map((p) => p.styleId))];
  const films = new Map(await Promise.all(styles.map(async (id) => [id, await filmsOf(id)])));
  return list.flatMap((p) => rendersOf(p, films.get(p.styleId)?.get(p.film), workspaceOf(getStyle(p.styleId)))).sort((a, b) => b.at - a.at);
};
