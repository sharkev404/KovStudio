// Styles. A style is one kit: a single kit file that unpacks into a workspace folder in the person's projects
// folder (<projects>/<Style>/), where every film in that style lives.
// The app does the whole setup the kit would otherwise ask the agent and the person to do by hand.
import { app, shell } from "electron";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { callBridge } from "./bridge.js";
import { findRunning, startJob } from "./jobs.js";
import { log } from "./log.js";
import { projectsRoot, resource, userData } from "./paths.js";
import { findBlender, run, which } from "./proc.js";
import { installInto } from "./system.js";
import { shareEngine } from "./share.js";
import { NOTHING_FOUND, ownWorkIn, plainName, removalPlan } from "./style-remove.js";

const stylesDir = () => resource("styles");
// Styles the person made themselves in Reverse Engineer Any Style live in the app's data folder, not in the app:
// one folder per style, with the same three files (style.json, kit.md, a thumbnail). They list under "My styles".
export const userStylesDir = () => userData("styles");
const LAB = "style-lab";
const hasManifest = (dir) => fs.existsSync(path.join(dir, "style.json"));
/** Is this the id of a style that comes with the app? */
export const shippedStyle = (id) => hasManifest(path.join(stylesDir(), String(id)));
const dirOfStyle = (id) => (shippedStyle(id) || !hasManifest(path.join(userStylesDir(), id)) ? path.join(stylesDir(), id) : path.join(userStylesDir(), id));
const isOwn = (id) => !shippedStyle(id) && hasManifest(path.join(userStylesDir(), id));

// styles/lineup.json: every style in the order they are shown, with its name, and which ones are released.
const lineup = () => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(stylesDir(), "lineup.json"), "utf8"));
    return { styles: j.styles || [], released: j.released || [], engineMb: j.engineMb || 110, browserMb: j.browserMb || 200 };
  } catch {
    return { styles: [], released: [], engineMb: 110, browserMb: 200 };
  }
};
/** A style that can be installed: listed as released (in development, RAS_ALL_STYLES=1 releases every style that has a manifest). */
const isReleased = (id) => isOwn(id) || lineup().released.includes(id) || (!app.isPackaged && process.env.RAS_ALL_STYLES === "1");

const readManifest = (id) => {
  try {
    const dir = dirOfStyle(id);
    const m = JSON.parse(fs.readFileSync(path.join(dir, "style.json"), "utf8"));
    const name = lineup().styles.find((x) => x.id === id)?.name || m.name; // the name on show is kept in one place
    // source: "lab" = made by the person in Reverse Engineer Any Style; lab: true = the Style Lab itself (the kit
    // of that section: it makes styles, not videos, and is known by its id)
    return { ...m, id, name, source: isOwn(id) ? "lab" : "app", lab: id === LAB, bridge: m.bridge || "tools/studio.mjs", noun: m.noun || "film", dir, kitPath: path.join(dir, m.kitFile || "kit.md") };
  } catch {
    return null;
  }
};

/** Every style of the app, in the lineup's order (styles on disk that the lineup does not name come last). */
export const styleIds = () => {
  const named = lineup().styles.map((x) => x.id);
  let onDisk = [];
  try {
    onDisk = fs
      .readdirSync(stylesDir(), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {}
  let own = [];
  try {
    own = fs
      .readdirSync(userStylesDir(), { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^[a-z][a-z0-9-]{0,47}$/.test(d.name) && isOwn(d.name))
      .map((d) => d.name);
  } catch {}
  return [...named, ...onDisk.filter((id) => !named.includes(id) && fs.existsSync(path.join(stylesDir(), id, "style.json"))).sort(), ...own.sort()];
};

export const getStyle = (id) => (id ? readManifest(id) : null);
export const workspaceOf = (style) => (style ? projectsRoot(style.folder || style.name) : projectsRoot());

/** Ask a style's kit something through its bridge (see bridge.js). */
export const studio = (style, args, opts) => callBridge(workspaceOf(style), style.bridge, args, opts);

export const kitVersion = (kitPath) => {
  try {
    const fd = fs.openSync(kitPath, "r");
    const buf = Buffer.alloc(600);
    fs.readSync(fd, buf, 0, 600, 0);
    fs.closeSync(fd);
    return buf.toString("utf8").match(/KIT VERSION:\s*([\w.\-]+)/)?.[1] || null;
  } catch {
    return null;
  }
};

// The "installed and checked" mark lives in the workspace itself, so it survives reinstalling the app and is
// never true for a folder the kit's doctor has not passed.
// The mark an installed style carries in its folder.
const MARK = ".kovstudio.json";
const markFile = (ws) => path.join(ws, MARK);
const readMark = (ws) => {
  try {
    return JSON.parse(fs.readFileSync(markFile(ws), "utf8"));
  } catch {
    return {};
  }
};

/** Quick state, from files only (no tools are run): not_installed | incomplete | ready. */
export const styleState = (style) => {
  const ws = workspaceOf(style);
  const has = (p) => fs.existsSync(path.join(ws, p));
  const mark = readMark(ws);
  const unpacked = has("CLAUDE.md") && has("package.json");
  // An install made by an older version of the app has no bridge yet: add the kit's new files (existing ones are kept).
  if (unpacked && mark.ready && !has(style.bridge) && fs.existsSync(style.kitPath)) {
    try {
      const u = unpackKit(style.kitPath, ws);
      log(`style ${style.id}: added ${u.written} new kit file(s) to an older install`);
    } catch (err) {
      log(`style ${style.id}: could not add new kit files (${err.message})`);
    }
  }
  // An installed kit older than the one this app ships is brought up to date (see updateInstalledKit).
  let now = mark;
  if (unpacked && mark.ready && has(style.bridge) && !style.lab) {
    if (updateInstalledKit(style)) now = readMark(ws);
    else recordKitFiles(style);
  }
  const state = !unpacked ? "not_installed" : has(style.bridge) && has("node_modules") && now.ready ? "ready" : "incomplete";
  return { state, workspace: ws, installedVersion: now.kitVersion || null, readyAt: now.readyAt || null };
};

/**
 * Store each identical engine file once for all installed styles (see share.js). Runs one pass at a time;
 * a pass over styles that are already shared only looks at file names and takes a moment.
 */
let sharing = null;
export const shareInstalled = () => {
  if (sharing) return sharing;
  sharing = (async () => {
    try {
      const workspaces = styleIds()
        .map(readManifest)
        .filter(Boolean)
        .map(workspaceOf)
        .filter((ws) => fs.existsSync(path.join(ws, "node_modules")));
      if (!workspaces.length) return { supported: true, linked: 0, savedBytes: 0 };
      const r = await shareEngine(workspaces, projectsRoot(".shared"));
      if (!r.supported) log(`styles: this disk cannot share files between styles (${r.reason || "not supported"}); each style keeps its own engine`);
      else if (r.linked || r.pruned) log(`styles: shared the engine between ${workspaces.length} style(s): ${r.linked} file(s), ${Math.round(r.savedBytes / 1e6)} MB saved${r.pruned ? `, ${r.pruned} unused file(s) removed` : ""}`);
      return r;
    } catch (err) {
      log(`styles: sharing the engine failed (${err.message})`);
      return { supported: false, linked: 0, savedBytes: 0 };
    } finally {
      sharing = null;
    }
  })();
  return sharing;
};

export const listStyles = () => {
  const line = lineup();
  const engineHere = styleIds().some((id) => {
    const m = readManifest(id);
    return m && fs.existsSync(path.join(workspaceOf(m), "node_modules", "hyperframes"));
  });
  // the Style Lab is a kit like the others, but it makes styles, not videos: it has its own page
  const ids = styleIds().filter((id) => !readManifest(id)?.lab);
  return ids.map((id) => {
    const s = readManifest(id);
    // what installing this style adds to this computer now: its own material, plus the engine and the render
    // browser if no style has brought them yet (they are shared by every style)
    const own = line.styles.find((x) => x.id === id)?.addsMb || null;
    const size = own ? { addsMb: engineHere ? own : own + line.engineMb + line.browserMb, sharedMb: engineHere ? 0 : line.engineMb + line.browserMb } : {};
    const home = s?.dir || path.join(stylesDir(), id);
    const thumbnail = path.join(home, s?.thumbnail || "thumbnail.webp");
    // the picture for a project card (16:9): the same thumbnail, a little smaller, with its own background continued
    const wide = path.join(home, "cover.webp");
    const cover = fs.existsSync(wide) ? wide : thumbnail;
    if (!s || !isReleased(id) || !fs.existsSync(s.kitPath)) {
      // not in this build yet: shown, so members see what is coming, but not installable
      const name = lineup().styles.find((x) => x.id === id)?.name || s?.name || id;
      return { id, name, source: isOwn(id) ? "lab" : "app", kit: s?.kit || "", tagline: s?.tagline || "", description: "", format: s?.format || "", engine: s?.engine || "", looks: 1, facts: [], includes: [], noun: s?.noun || "video", kinds: [], requires: [], setup: {}, steps: [], prompts: [], thumbnail, cover, kitAvailable: false, kitVersion: null, missing: [], state: "coming", workspace: null, installedVersion: null, readyAt: null };
    }
    return {
      id: s.id,
      name: s.name,
      source: s.source, // "lab": the person's own, made in Reverse Engineer Any Style
      hasPicture: fs.existsSync(thumbnail),
      kit: s.kit,
      tagline: s.tagline,
      description: s.description,
      format: s.format,
      engine: s.engine,
      looks: s.looks || 1,
      facts: s.facts || [],
      includes: s.includes || [],
      noun: s.noun,
      kinds: s.kinds || [],
      requires: s.requires || [],
      setup: { ...(s.setup || {}), ...size },
      steps: s.steps || [],
      prompts: s.prompts || [],
      thumbnail,
      cover,
      kitAvailable: true,
      kitVersion: kitVersion(s.kitPath),
      missing: missingTools(s),
      ...styleState(s),
    };
  });
};

/**
 * Write the files embedded in a kit file. Existing files are kept, so a member's own films are never touched
 * (`force` replaces them: only for a kit whose own files nobody edits, see lab.js).
 */
export function unpackKit(kitPath, dest, { force = false } = {}) {
  let written = 0;
  let kept = 0;
  for (const { rel, text } of kitEntries(kitPath)) {
    const target = path.join(dest, rel);
    if (fs.existsSync(target) && !force) kept++;
    else {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, text);
      written++;
    }
  }
  return { written, kept };
}

/** The files a kit file holds: [{ rel, text }], each text exactly as it is written to disk. */
export function kitEntries(kitPath) {
  const lines = fs.readFileSync(kitPath, "utf8").split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^<!-- FILE: (.+?) -->$/);
    if (!m) continue;
    const fence = lines[i + 1]?.match(/^(`{3,})/)?.[1];
    if (!fence) continue;
    let j = i + 2;
    while (j < lines.length && lines[j] !== fence) j++;
    const rel = m[1].trim();
    if (rel.includes("..") || path.isAbsolute(rel)) throw new Error(`The kit file names a path outside its folder: ${rel}`);
    out.push({ rel, text: lines.slice(i + 2, j).join("\n") + "\n" });
    i = j;
  }
  return out;
}

// ── bringing an installed style up to the kit this app ships ──────────────────────────────────────────────────
// A member's films are never kit files, so they are never touched. The kit's own files (guides, skills, engine,
// tools) are replaced by the newer ones, with one exception: a file that was changed in the member's folder (the
// kit's style-note skill writes their taste into STYLE.md, for one) is kept as it is, and the new version is put
// beside it in .kit-update/<version>/, for the AI to bring their notes over (see kitNotes).
// "Changed" is told from what the app knows a kit file looked like: the record it keeps in the folder
// (.kit-files.json: path → sha1, written at every install and update) and the style's history.json in the app
// (the same for the kit versions shipped before that record existed).
const KIT_FILES = ".kit-files.json";
const UPDATE_DIR = ".kit-update";
const sha1 = (text) => createHash("sha1").update(text).digest("hex");
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};
const versionParts = (v) => String(v || "").split(/[.\-]/).map((x) => Number(x) || 0);
export const isNewer = (a, b) => {
  const [x, y] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
};
let styleBusy = () => false;
/** chat.js says whether the AI is at work in a film of a style: its kit is not replaced under the AI's hands. */
export const setStyleBusy = (fn) => {
  styleBusy = fn;
};

/** Keep the record of the kit's files as installed (path → sha1), when the folder holds the shipped version and has none. */
function recordKitFiles(style) {
  const ws = workspaceOf(style);
  const shipped = kitVersion(style.kitPath);
  if (!shipped || readMark(ws).kitVersion !== shipped) return;
  const file = path.join(ws, KIT_FILES);
  if (readJson(file)?.version === shipped) return;
  try {
    fs.writeFileSync(file, JSON.stringify({ version: shipped, files: Object.fromEntries(kitEntries(style.kitPath).map((e) => [e.rel, sha1(e.text)])) }) + "\n");
  } catch {}
}

/**
 * Bring an installed style's kit up to the version this app ships. Returns what it did, or null when there was
 * nothing to do (same version, a newer one installed, or the AI is at work there: next time).
 */
export function updateInstalledKit(style) {
  const ws = workspaceOf(style);
  const mark = readMark(ws);
  const shipped = kitVersion(style.kitPath);
  if (!mark.ready || !shipped || !mark.kitVersion || mark.kitVersion === shipped || !isNewer(shipped, mark.kitVersion)) return null;
  if (styleBusy(style.id)) return null;
  try {
    const history = readJson(path.join(style.dir, "history.json")) || {};
    const recorded = readJson(path.join(ws, KIT_FILES))?.files || {};
    const asShipped = (rel) => new Set([recorded[rel], ...Object.values(history).map((v) => v?.[rel])].filter(Boolean));
    const deps = (pkg) => JSON.stringify([pkg?.dependencies || {}, pkg?.devDependencies || {}]);
    const depsBefore = deps(readJson(path.join(ws, "package.json")));
    const did = { from: mark.kitVersion, to: shipped, added: 0, replaced: 0, same: 0, kept: [] };
    const files = {};
    for (const { rel, text } of kitEntries(style.kitPath)) {
      const target = path.join(ws, rel);
      files[rel] = sha1(text);
      const write = (to) => {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, text);
      };
      if (!fs.existsSync(target)) {
        write(target);
        did.added++;
        continue;
      }
      const here = sha1(fs.readFileSync(target, "utf8"));
      const was = recorded[rel] || history[mark.kitVersion]?.[rel]; // this file in the kit version that is installed
      if (here === files[rel] || was === files[rel]) did.same++; // already the new one, or the kit did not change it (a change made here stands)
      else if (asShipped(rel).has(here)) {
        write(target);
        did.replaced++;
      } else {
        write(path.join(ws, UPDATE_DIR, shipped, rel)); // changed here: kept, the new version beside it
        did.kept.push(rel);
      }
    }
    fs.writeFileSync(path.join(ws, KIT_FILES), JSON.stringify({ version: shipped, files }) + "\n");
    // new packages need the install to run again: the style then shows "Finish setting up"
    const needsInstall = deps(readJson(path.join(ws, "package.json"))) !== depsBefore;
    fs.writeFileSync(markFile(ws), JSON.stringify({ ...mark, ready: needsInstall ? false : mark.ready, kitVersion: shipped, updatedAt: Date.now(), updatedFrom: mark.kitVersion, pending: did.kept.length ? { version: shipped, files: did.kept } : undefined, by: "KovStudio" }, null, 2) + "\n");
    log(`style ${style.id}: the installed kit was brought from ${did.from} to ${did.to} (${did.added} added, ${did.replaced} replaced, ${did.same} unchanged, ${did.kept.length} kept because they were changed here${did.kept.length ? `: ${did.kept.join(", ")}` : ""})`);
    // the kit's own setup brings its built-in films in line with the new engine (finished parts are skipped)
    if (!needsInstall) studio(style, ["setup"]).then((r) => log(`style ${style.id}: setup after the update ${r.ok ? "finished" : `did not finish (${r.error || "unknown"})`}`), () => {});
    return did;
  } catch (err) {
    log(`style ${style.id}: the installed kit could not be updated (${err.message})`);
    return null;
  }
}

/**
 * What the AI is told about the kit it works in: its version (so a conversation begun under an older kit learns
 * that the files changed), and the files that were kept at an update and still wait to be brought together.
 */
export function kitNotes(style) {
  if (!style || style.lab) return [];
  const ws = workspaceOf(style);
  const mark = readMark(ws);
  if (!mark.kitVersion) return [];
  const out = [`This style's kit is version ${mark.kitVersion}; the app keeps it up to date. The files on disk are the authority: if this conversation began before the kit was last updated, read CLAUDE.md again before you build anything, and read a guide or a skill again before you rely on what you remember of it.`];
  const waiting = (mark.pending?.files || []).filter((rel) => fs.existsSync(path.join(ws, UPDATE_DIR, mark.pending.version, rel)));
  if (waiting.length)
    out.push(
      `When the kit was updated to ${mark.pending.version}, ${waiting.length === 1 ? "one of its files" : `${waiting.length} of its files`} had been changed in this folder (the person's own notes and preferences, or edits of yours) and ${waiting.length === 1 ? "was" : "were"} kept as ${waiting.length === 1 ? "it is" : "they are"}: ${waiting.join(", ")}. The new version of each is in ${UPDATE_DIR}/${mark.pending.version}/ at the same path. Before you build anything: for each, take the new version, bring the person's own notes and the rules they changed over into it (in STYLE.md that is the Author notes table and every value marked as theirs), put the result in place of the old file, and delete its copy in ${UPDATE_DIR}/. Tell the person in one line that their notes were carried into the updated kit.`,
    );
  return out;
}

/** Run the kit's own check. Returns { ready, checks } or { ready: false, error }. */
export const doctor = async (style) => {
  if (!fs.existsSync(path.join(workspaceOf(style), style.bridge))) return { ready: false, error: "The style is not installed yet." };
  const r = await studio(style, ["doctor"]);
  return r.data && typeof r.data.ready === "boolean" ? r.data : { ready: false, error: r.error || "The check could not run." };
};

/** The version of a style's kit as shipped, and as installed in its workspace (null when unknown). */
export const kitVersions = (style) => ({ shipped: kitVersion(style.kitPath), installed: readMark(workspaceOf(style)).kitVersion || null });
/** Write down that the installed workspace now holds the shipped kit's files (it stays "ready" as it was). */
export const markKitVersion = (style) => {
  const ws = workspaceOf(style);
  try {
    fs.writeFileSync(markFile(ws), JSON.stringify({ ...readMark(ws), kitVersion: kitVersion(style.kitPath), updatedAt: Date.now(), by: "KovStudio" }, null, 2) + "\n");
  } catch {}
};

const markReady = (style, ready) => {
  try {
    const was = readMark(workspaceOf(style)); // files kept at an update still wait to be brought together
    fs.writeFileSync(markFile(workspaceOf(style)), JSON.stringify({ ready, readyAt: ready ? Date.now() : null, kitVersion: kitVersion(style.kitPath), style: style.id, ...(was.pending ? { pending: was.pending } : null), by: "KovStudio" }, null, 2) + "\n");
  } catch {}
};

/** Tools a style needs on this computer, with the ones that are missing. */
const TOOL_NAMES = { node: "Node.js", ffmpeg: "ffmpeg", uv: "uv", curl: "curl", blender: "Blender" };
export const missingTools = (style) =>
  (style.requires?.length ? style.requires : ["node", "ffmpeg", "uv", "curl"]).filter((t) => (t === "blender" ? !findBlender() : !which(t))).map((t) => TOOL_NAMES[t] || t);

/** Install (or finish, or repair) a style. Safe to run again: finished steps are quick. */
export const installStyle = (id) => {
  const style = getStyle(id);
  if (!style) throw new Error("Unknown style.");
  if (removing.has(String(id))) throw new Error("This style is being removed.");
  // On Windows a folder name ending in a dot or a space, or with ~ or a colon, is one folder to this app and
  // another to the tools it starts there: the style would be installed into some other folder. Only a style the
  // person made can carry such a name (style-remove.js: plainName).
  if (process.platform === "win32" && style.source === "lab" && !plainName(style.folder || style.name)) throw new Error(`Windows cannot keep a folder named “${style.folder || style.name}” apart from other folders. Ask in the style's Reverse Engineer project to give the style a plain name, then save it as your style again.`);
  if (!fs.existsSync(style.kitPath)) throw new Error("This style's kit file is not in the app yet.");
  const steps = style.steps?.length ? style.steps : [{ id: "unpack" }, { id: "packages" }, { id: "build" }, { id: "check" }];
  const { job, existing } = startJob({ kind: "style", key: `style:${id}`, title: `Installing ${style.name}`, stepCount: steps.length, meta: { styleId: id } });
  if (existing) return job.id;
  (async () => {
    const ws = workspaceOf(style);
    const label = (sid) => steps.find((s) => s.id === sid)?.label || sid;
    const idx = (sid) => steps.findIndex((s) => s.id === sid) + 1;
    const stopIfCancelled = () => {
      if (job.signal.aborted) throw new Error("cancelled");
    };
    try {
      // Blender is the one tool only some styles need, so it is fetched here, with the style that asks for it
      if (missingTools(style).includes("Blender")) {
        job.log("This style draws its pictures with Blender. Installing it first (free, about 400 MB)…");
        try {
          await installInto(job, "blender");
        } catch (err) {
          stopIfCancelled();
          throw Object.assign(new Error(`Blender could not be installed. ${err.message}`), { hint: "Check your internet connection and press Install again, or install Blender from blender.org yourself." });
        }
        stopIfCancelled();
      }
      const npm = which("npm");
      const missing = missingTools(style);
      if (missing.length || !npm) {
        throw Object.assign(new Error(`${missing.join(", ") || "npm"} ${missing.length > 1 ? "are" : "is"} missing.`), {
          hint: "Open the system check on Home and install what is missing, then install the style again.",
        });
      }

      job.step(label("unpack"), idx("unpack"));
      fs.mkdirSync(ws, { recursive: true });
      const u = unpackKit(style.kitPath, ws);
      job.log(`Wrote ${u.written} file(s)${u.kept ? `, kept ${u.kept} that were already there` : ""} in ${ws}`);
      // a fresh install: what the kit's files look like is written down, so a later update can tell which were changed
      if (!u.kept && !fs.existsSync(path.join(ws, KIT_FILES))) fs.writeFileSync(path.join(ws, KIT_FILES), JSON.stringify({ version: kitVersion(style.kitPath), files: Object.fromEntries(kitEntries(style.kitPath).map((e) => [e.rel, sha1(e.text)])) }) + "\n");

      job.step(label("packages"), idx("packages"));
      const inst = await run(npm, ["install", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: ws, signal: job.signal, onLine: (l) => job.log(l) });
      stopIfCancelled();
      if (inst.code !== 0) throw Object.assign(new Error("Installing the engine did not finish."), { hint: "Check your internet connection and press Install again. It carries on where it stopped." });

      job.step(label("build"), idx("build"));
      const setup = await studio(style, ["setup"], {
        signal: job.signal,
        onLine: (l) => {
          const pct = l.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
          if (pct) job.progress(Math.min(1, Number(pct[1]) / 100));
          if (!/^\s*[\d.]+\s*%\s*$/.test(l)) job.log(l);
        },
      });
      stopIfCancelled();
      if (!setup.ok) throw Object.assign(new Error(setup.error || "Building the kit's files did not finish."), { hint: "Press Install again. Finished parts are skipped, so it carries on where it stopped." });

      job.step(label("check"), idx("check"));
      const d = await doctor(style);
      for (const c of d.checks || []) job.log(`${c.ok ? "✓" : c.soft ? "·" : "✗"} ${c.name}  ${c.detail || ""}`);
      if (!d.ready) {
        markReady(style, false);
        const bad = (d.checks || []).filter((c) => !c.ok && !c.soft).map((c) => c.name);
        throw Object.assign(new Error(bad.length ? `Not ready yet: ${bad.join(", ")}.` : d.error || "The final check did not pass."), { hint: "Press Install again to repair it." });
      }
      markReady(style, true);
      log(`style ${id} installed in ${ws}`);
      // the engine files this style has in common with the other styles are kept once on disk
      const shared = await shareInstalled();
      if (shared.linked) job.log(`Shared the engine with your other styles: ${Math.round(shared.savedBytes / 1e6)} MB saved`);
      job.finish({ styleId: id, workspace: ws });
    } catch (err) {
      if (job.signal.aborted) return job.cancelled();
      job.fail(err, err.hint || "Press Install again.");
    }
  })();
  return job.id;
};

// ── removing a style the person made themselves ──────────────────────────────────────────────────────────────
// Its entry in the app's data and its working folder go to the Trash, where they can be restored; nothing is
// deleted. A style that comes with the app is never removed, and neither is one a project was made in (`projects`,
// counted by ipc.js) or one being installed or checked. The working folder goes only when it is plainly this
// style's own and holds no film of the person's: style-remove.js holds the rules. The style project it was made
// from stays, so the style can be added again.
const removing = new Set(); // style ids on their way to the Trash: nothing is installed or checked meanwhile
const checking = new Set();
const OWN_ID = /^[a-z][a-z0-9-]{0,47}$/;

/**
 * What of the person's own is in a style's folder, as the kit itself says: films beyond the ones the kit came
 * with, and exported videos of any film (also of the kit's own starter). null when the kit cannot be asked.
 */
const ownWork = async (style) => {
  try {
    const r = await studio(style, ["info", "--all"], { signal: AbortSignal.timeout(20000) });
    if (!r.ok || !Array.isArray(r.data?.films)) return null;
    return { films: r.data.films.filter((f) => !f.builtIn).length, exports: r.data.films.reduce((n, f) => n + (Array.isArray(f.renders) ? f.renders.length : 0), 0) };
  } catch {
    return null;
  }
};

/** Is this style on its way to the Trash? Nothing is installed, checked, added or made in it meanwhile. */
export const styleBeingRemoved = (id) => removing.has(String(id));
// The other way round: while a project is being made in a style (the kit writes its film, then the app notes the
// project), the style is in use and is not removed. Without it a film written a moment after the folder was
// looked through would go to the Trash with it.
const making = new Map(); // style id → how many projects are being made in it right now
/** Run `fn` as work in this style. Refused while the style is being removed; the style is not removed until it ends. */
export const whileUsingStyle = async (id, fn) => {
  const sid = String(id);
  if (removing.has(sid)) throw new Error("This style is being removed.");
  making.set(sid, (making.get(sid) || 0) + 1);
  try {
    return await fn();
  } finally {
    if (making.get(sid) <= 1) making.delete(sid);
    else making.set(sid, making.get(sid) - 1);
  }
};

/**
 * What removing this style would do, without doing it: { ok: false, code, reason, projects } or
 * { ok: true, trash, workspace, kept, id, name, folder }. `held`: the caller already holds the removal lock.
 */
export const ownStyleRemoval = async (id, { projects = 0, held = false } = {}) => {
  const sid = String(id || "");
  if (!OWN_ID.test(sid)) return { ok: false, code: "unknown", reason: "That style is not one of your own styles." }; // before any path is built from it
  const own = isOwn(sid);
  const style = own ? readManifest(sid) : null; // null too when its style.json cannot be read: then only the entry goes
  const given = style ? workspaceOf(style) : null;
  const input = {
    id: sid,
    own,
    shipped: shippedStyle(sid) || sid === LAB, // the Style Lab is the app's too, wherever its kit sits
    entry: path.join(userStylesDir(), sid),
    entriesRoot: userStylesDir(),
    workspace: given,
    projectsRoot: projectsRoot(),
    otherWorkspaces: styleIds()
      .filter((x) => x !== sid)
      .map(readManifest)
      .filter(Boolean)
      .map(workspaceOf),
    installedBy: given ? readMark(given).style || null : null,
    projects,
    busy: (!held && removing.has(sid)) || checking.has(sid) || making.has(sid) || !!findRunning(`style:${sid}`) || styleBusy(sid),
  };
  let plan = removalPlan({ ...input, films: 0, found: NOTHING_FOUND });
  // Only a folder that could go at all is looked into, twice over. The folder itself is read for the person's
  // videos, recordings, added files, own films and a changed starter film. And the kit is asked for films that
  // are not its own and for exports: a film made in Claude Code, or left when a project was removed, has no
  // project in the app, and an export of the kit's own starter film is still the person's video.
  if (plan.ok && plan.workspace) {
    let kit = [];
    try {
      kit = fs.existsSync(style.kitPath) ? kitEntries(style.kitPath) : [];
    } catch {}
    const found = ownWorkIn(plan.workspace, { kit });
    const said = await ownWork(style);
    plan = removalPlan({ ...input, films: said ? said.films : null, exports: said ? said.exports : 0, found });
  }
  if (!plan.ok) return { ...plan, projects };
  return { ...plan, id: sid, name: style?.name || sid, folder: given && fs.existsSync(given) ? path.basename(given) : null };
};

/**
 * Do it. `expect`: whether the question the person answered said the folder goes; when what would happen is no
 * longer that, nothing is moved and the fresh answer comes back, to be asked again.
 */
export const removeOwnStyle = async (id, { projects = 0, expect = null } = {}) => {
  const sid = String(id || "");
  if (removing.has(sid)) throw new Error("This style is already being removed.");
  removing.add(sid); // from here on nothing is installed, checked or made in it (the look into the folder takes a moment)
  try {
    const plan = await ownStyleRemoval(sid, { projects, held: true });
    if (!plan.ok) throw new Error(plan.reason);
    if (expect != null && !!plan.workspace !== !!expect) return { removed: false, changed: true, plan };
    for (const p of plan.trash) {
      try {
        await shell.trashItem(p);
      } catch (err) {
        log(`style ${sid}: could not move ${p} to the Trash (${err.message})`);
        // The working folder goes first. When it cannot go, nothing has moved and the style is as it was. When
        // it went and the entry cannot, the style is still listed (as not installed) and Remove finishes the job.
        if (p === plan.workspace) throw new Error("The style's folder could not be moved to the Trash. Something is still using it: close what has it open, then try again. Nothing was removed.");
        throw new Error(plan.workspace ? "The style's folder is in the Trash, but the style itself could not be moved there. Press Remove again." : "The style could not be moved to the Trash. Try again.");
      }
    }
    log(`style ${sid}: removed by the person, ${plan.trash.length} folder(s) to the Trash${plan.kept ? ` (its working folder stays: ${plan.kept})` : ""}`);
    return { removed: true, id: sid, name: plan.name, workspace: plan.workspace, folder: plan.folder, kept: plan.kept };
  } finally {
    removing.delete(sid);
  }
};

/** Re-run the kit's doctor and remember the answer (Styles > Check). */
export const checkStyle = async (id) => {
  const style = getStyle(id);
  if (!style) throw new Error("Unknown style.");
  if (removing.has(String(id))) throw new Error("This style is being removed.");
  checking.add(String(id));
  try {
    const d = await doctor(style);
    markReady(style, !!d.ready);
    return d;
  } finally {
    checking.delete(String(id));
  }
};
