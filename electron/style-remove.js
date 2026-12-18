// What removing one of the person's own styles may move to the Trash. Electron-free, so it is checked without the
// app and without a Windows computer: node dev/style-remove-check.mjs.
//
// The rules are narrow on purpose:
//   - Only a style the person made in Reverse Engineer Any Style can be removed. A style that comes with the app
//     never is: the styles the app ships with stay.
//   - Not while a project was made in it, and not while it installs.
//   - Of its working folder, only what is plainly this style's own install and holds no film of the person's: a
//     folder directly inside their projects folder, under a plain name that means the same folder however
//     a system reads it, that no other style works in, that holds a kit the app unpacked, and in which the kit
//     reports no film beyond the ones it came with and no exported video. Anything else is left where it is and
//     only the style's entry goes. Removing a style never takes a video with it.
// Nothing is ever deleted: the answer is a list of folders for the Trash, where they can be restored.
import fs from "node:fs";
import path from "node:path";

const ID = /^[a-z][a-z0-9-]{0,47}$/;

/** Is `p` a folder directly inside `root`: one level down, not the root itself, not outside it? */
export const childOf = (root, p, P = path) => {
  if (!root || !p) return false;
  const rel = P.relative(P.resolve(String(root)), P.resolve(String(p)));
  return !!rel && rel !== "." && !rel.startsWith("..") && !P.isAbsolute(rel) && !/[\\/]/.test(rel);
};

/**
 * A folder name that means the same folder to every part of every system. Windows has names that do not: one
 * ending in a dot or a space is a folder of its own to Node and the folder without them to the Recycle Bin (a
 * name of one space is then the folder it sits in), a name with ~ can be the short name of another folder, a
 * colon starts a stream, and con, nul, com1 … are devices. A folder under such a name is never sent to the Trash.
 */
export const plainName = (name) => {
  const n = String(name ?? "");
  return n.length > 0 && n.length <= 120 && n === n.trim() && !/^\.|[. ]$/.test(n) && !/[<>:"/\\|?*~\u0000-\u001f\u007f]/.test(n) && !/^(con|prn|aux|nul|conin\$|conout\$|(com|lpt)[\d¹²³])(\..*)?$/i.test(n);
};

const VIDEO = /\.(mp4|mov|m4v|webm|mkv|avi)$/i;
const SOUND = /\.(wav|mp3|m4a|aac|flac|ogg|aiff?)$/i;
/** "Nothing of the person's own was found": for a first look at whether a folder could go at all, before it is read. */
export const NOTHING_FOUND = Object.freeze({ videos: 0, sounds: 0, added: 0, films: 0, changed: 0, full: true });
// A style's own sounds, made again by its set-up whenever they are missing: the effects made in code, and the
// style's library, downloaded and cut from the recipes in sfx/library.json. The library counts as the kit's own
// only while that file still reads as the kit wrote it: once it was changed, what was cut from it may be the person's.
const KIT_SOUNDS = "public/sfx/builtin/";
const KIT_LIBRARY = "public/sfx/lib/";
const LIBRARY_RECIPES = "sfx/library.json";

/**
 * What of the person's own a style's working folder holds, read from the disk itself. The kit is asked too
 * (styles.js), but an own style's tools were written by the AI, so its answer is not taken alone.
 *   videos   video files anywhere (a fresh install has none: every one is an export or something the person put there)
 *   sounds   sound files anywhere but the kit's own effects and its own sound library (voice recordings, music)
 *   added    files in inbox/, where the person's own material goes
 *   films    folders in src/films/ that the kit did not come with
 *   changed  files of the kit's own films that no longer read as the kit wrote them (the starter film, edited);
 *            words.json is left out: the set-up writes it again from the script
 * node_modules, dot-folders and links are not entered. `full` is false when the folder was too large to read to
 * the end: the caller then keeps it.
 * @param {string} ws
 * @param {{kit?: {rel: string, text: string}[], io?: typeof fs}} [o] the kit's own files, as its kit file holds them
 */
export const ownWorkIn = (ws, { kit = [], io = fs } = {}, P = path) => {
  const out = { videos: 0, sounds: 0, added: 0, films: 0, changed: 0, full: true };
  const same = (a, b) => String(a).replace(/\r\n/g, "\n") === String(b).replace(/\r\n/g, "\n"); // a tool on Windows may have rewritten the line ends
  const asKitWrote = (k) => {
    try {
      return same(io.readFileSync(P.join(ws, ...k.rel.split("/")), "utf8"), k.text);
    } catch {
      return null; // not there
    }
  };
  const recipes = kit.find((k) => k.rel === LIBRARY_RECIPES);
  const libraryIsKits = !!recipes && asKitWrote(recipes) === true;
  let seen = 0;
  const walk = (dir, rel, depth) => {
    let entries = [];
    try {
      entries = io.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (++seen > 40000 || depth > 12) return void (out.full = false);
      if (e.name === "node_modules" || e.name.startsWith(".") || e.isSymbolicLink()) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(P.join(dir, e.name), r, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      const inInbox = r.toLowerCase().startsWith("inbox/");
      if (VIDEO.test(e.name)) out.videos += 1;
      else if (SOUND.test(e.name) && !r.toLowerCase().startsWith(KIT_SOUNDS) && !(libraryIsKits && r.toLowerCase().startsWith(KIT_LIBRARY))) out.sounds += 1;
      else if (inInbox && !/^readme(\.md|\.txt)?$/i.test(e.name)) out.added += 1;
    }
  };
  walk(ws, "", 0);
  // films: what src/films/ holds beyond the kit's own, and the kit's own films as the kit wrote them
  const kitFilms = new Set(kit.map((k) => k.rel.match(/^src\/films\/([^/]+)\//)?.[1]).filter(Boolean));
  try {
    for (const e of io.readdirSync(P.join(ws, "src", "films"), { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith(".") && !kitFilms.has(e.name)) out.films += 1;
  } catch {}
  for (const k of kit) if (/^src\/films\//.test(k.rel) && !/\/words\.json$/.test(k.rel) && asKitWrote(k) === false) out.changed += 1; // a kit file that is gone is not the person's work
  return out;
};

// Two names can lead to one folder: capitals (Mac and Windows do not tell them apart), a short name like DOCUME~1
// (Windows), a link, an accent written two ways (Mac). So folders are compared by where they really are on the
// disk, as the system itself answers it, and after that without capitals. Being stricter than a system needs
// can only answer "another style works there, leave it" more often, never "trash it".
const realOf = (p) => {
  try {
    return fs.realpathSync.native(String(p));
  } catch {
    return null; // not there
  }
};
const fold = (p, P) => P.resolve(String(p)).normalize("NFC").toLowerCase();

/**
 * @param {object} x
 * @param {string} x.id the style's id
 * @param {boolean} x.own it is in the person's own styles (made in Reverse Engineer Any Style)
 * @param {boolean} x.shipped a style with this id comes with the app
 * @param {string} x.entry the style's folder in the app's data (style.json, kit.md, thumbnail)
 * @param {string} x.entriesRoot the folder that holds the person's own styles
 * @param {string|null} x.workspace where the style is installed and its films live
 * @param {string} x.projectsRoot the person's projects folder
 * @param {string[]} x.otherWorkspaces the working folders of every other style (the app's, the lab's, other own ones)
 * @param {string|null} [x.installedBy] the id of the style the working folder's install mark names, when it names one
 * @param {number|null} [x.films] films in the folder beyond the ones the kit came with, as the kit says; null: it could not be asked
 * @param {number} [x.exports] exported videos in the folder, of any film (also of the kit's own), as the kit says
 * @param {{videos: number, sounds: number, added: number, films: number, changed: number, full: boolean}|null} [x.found] what the
 *   folder itself holds of the person's own (ownWorkIn); null: it was not looked through, and then it stays
 * @param {number} x.projects how many projects were made in the style
 * @param {boolean} x.busy it is being installed or checked, or the AI is at work in it
 * @param {(p: string) => boolean} [x.exists]
 * @param {(p: string) => string|null} [x.real] where a folder really is on the disk (null when it is not there)
 * @returns {{ok: false, code: string, reason: string} | {ok: true, trash: string[], workspace: string|null, kept: string|null}}
 */
export const removalPlan = ({ id, own, shipped, entry, entriesRoot, workspace, projectsRoot, otherWorkspaces = [], installedBy = null, films = 0, exports = 0, found = null, projects = 0, busy = false, exists = fs.existsSync, real = realOf }, P = path) => {
  const no = (code, reason) => ({ ok: false, code, reason });
  const sid = String(id || "");
  if (shipped) return no("not-own", "This style comes with KovStudio and stays. Only a style you made yourself can be removed.");
  if (!ID.test(sid) || !own || !childOf(entriesRoot, entry, P) || P.basename(String(entry)) !== sid) return no("unknown", "That style is not one of your own styles.");
  if (busy) return no("busy", "This style is being worked on. Wait until that has finished, then remove it.");
  if (projects > 0) return no("projects", `${projects === 1 ? "One project was" : `${projects} projects were`} made in this style. Remove ${projects === 1 ? "it" : "them"} on the Projects page first.`);

  // the working folder: only when it is plainly this style's own install, with no film of the person's in it
  let kept = null;
  const trash = [];
  const given = workspace ? P.basename(String(workspace)) : "";
  const ws = workspace ? real(workspace) : null; // where it really is; null: nothing is there
  if (ws) {
    const root = real(projectsRoot);
    const others = otherWorkspaces.map((w) => (w ? real(w) : null)).filter(Boolean);
    const marked = exists(P.join(ws, ".kovstudio.json")); // an install that was finished or checked at least once
    const unpacked = marked || (exists(P.join(ws, "CLAUDE.md")) && exists(P.join(ws, "package.json")));
    // (a dot-folder in the projects folder is the app's: .shared holds the engine files all styles have in common)
    if (!root || !childOf(root, ws, P) || !plainName(given) || P.basename(ws) !== given) kept = "it is not a plain folder of its own inside your projects folder";
    else if (others.some((w) => fold(w, P) === fold(ws, P))) kept = "another style works in the same folder";
    else if (installedBy && installedBy !== sid) kept = "another style was installed in it";
    else if (!unpacked) kept = "it does not hold this style's files";
    else if (films == null && marked) kept = "the app could not look inside it for films";
    else if (!found) kept = "the app did not look through it";
    else if (!found.full) kept = "it is too large for the app to look through";
    else {
      // the kit's answer and the disk's, whichever counts more
      const n = { films: Math.max(films || 0, found?.films || 0), videos: Math.max(exports || 0, found?.videos || 0), sounds: found?.sounds || 0, added: found?.added || 0, changed: found?.changed || 0 };
      const some = (k, one, many) => (n[k] > 0 ? (n[k] === 1 ? one : `${n[k]} ${many}`) : null);
      const mine = [
        some("films", "a film that is not a project", "films that are not projects"),
        some("videos", "a video", "videos"),
        some("sounds", "a sound recording", "sound recordings"),
        some("added", "a file you added", "files you added"),
        !n.films && n.changed > 0 ? "a starter film you changed" : null,
      ].filter(Boolean);
      if (mine.length) kept = `it holds ${mine.length > 1 ? `${mine.slice(0, -1).join(", ")} and ${mine.at(-1)}` : mine[0]}`;
    }
    if (!kept) trash.push(ws);
  }
  trash.push(entry);
  return { ok: true, trash, workspace: trash.length === 2 ? ws : null, kept };
};
