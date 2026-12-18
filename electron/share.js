// One engine for every style.
// Each style's folder has its own node_modules (HyperFrames and its helper packages), and most of those files are
// byte-for-byte the same in every style. This keeps one copy of each identical file in a store folder next to the
// styles (<projects folder>/.shared/) and makes every style's file a hard link to it: the same file on disk under
// several names. Nothing a kit's tools see changes: the paths, the contents and the permissions are the same.
//
// What that means in practice:
//   - a style's folder still works when it is moved (on the same disk the links stay; on another disk it becomes
//     a full copy) or deleted (the other styles keep their files);
//   - styles are not tied to one engine version: only identical files are shared;
//   - on a disk that cannot do hard links (some external drives) nothing is shared and nothing breaks.
// This file has no Electron in it.
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const MIN_BYTES = 4096; // smaller files take one disk block either way
const tick = () => new Promise((r) => setImmediate(r));

/** Every regular file under a node_modules folder that is worth sharing (links and dot-folders are left alone). */
const filesIn = (dir, out = []) => {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".") || e.name === "package-lock.json") continue; // caches and state a tool may rewrite
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) filesIn(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out;
};

const idOf = (st) => `${st.dev}:${st.ino}`;

/**
 * Share identical engine files between style folders.
 * `workspaces` are the styles' folders; `storeDir` is where the single copies live (on the same disk).
 * Resolves { supported, linked, savedBytes, storeFiles, pruned }. Safe to run again: shared files are skipped.
 */
export const shareEngine = async (workspaces, storeDir) => {
  const result = { supported: true, linked: 0, savedBytes: 0, storeFiles: 0, pruned: 0 };
  try {
    fs.mkdirSync(storeDir, { recursive: true });
  } catch {
    return { ...result, supported: false };
  }

  // what is in the store now: by disk identity (to recognise files already shared) and by name
  const inStore = new Set();
  const storeEntries = [];
  for (const sub of fs.readdirSync(storeDir, { withFileTypes: true })) {
    if (!sub.isDirectory()) continue;
    for (const name of fs.readdirSync(path.join(storeDir, sub.name))) {
      const p = path.join(storeDir, sub.name, name);
      try {
        const st = fs.statSync(p, { bigint: true });
        inStore.add(idOf(st));
        storeEntries.push({ p, st });
      } catch {}
    }
  }

  let n = 0;
  for (const ws of workspaces) {
    for (const file of filesIn(path.join(ws, "node_modules"))) {
      if (++n % 200 === 0) await tick(); // keep the app responsive
      let st;
      try {
        st = fs.statSync(file, { bigint: true });
      } catch {
        continue;
      }
      if (st.size < MIN_BYTES || inStore.has(idOf(st))) continue;
      let hash;
      try {
        hash = createHash("sha256").update(await fs.promises.readFile(file)).digest("hex");
      } catch {
        continue;
      }
      // files that may be run keep their own copy in the store, so permissions never mix
      const runnable = (Number(st.mode) & 0o111) !== 0;
      const stored = path.join(storeDir, hash.slice(0, 2), `${hash}${runnable ? "-x" : ""}`);
      try {
        if (!fs.existsSync(stored)) {
          fs.mkdirSync(path.dirname(stored), { recursive: true });
          fs.linkSync(file, stored); // the first style to have this file gives the store its copy: no bytes are moved
          inStore.add(idOf(st));
          result.storeFiles++;
          continue;
        }
        const kept = fs.statSync(stored, { bigint: true });
        if (kept.size !== st.size) continue;
        const tmp = `${file}.ras-share-${process.pid}`;
        fs.linkSync(stored, tmp);
        try {
          fs.renameSync(tmp, file); // swaps the style's copy for the shared one in a single step
        } catch (err) {
          fs.rmSync(tmp, { force: true });
          if (["EPERM", "EBUSY", "EACCES"].includes(err.code)) continue; // the file is in use right now: next time
          throw err;
        }
        inStore.add(idOf(kept));
        result.linked++;
        result.savedBytes += Number(st.size);
      } catch (err) {
        // this disk cannot link files (another disk, or a format without hard links): leave everything as it is
        if (["EXDEV", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EMLINK", "ENOSYS"].includes(err.code)) return { ...result, supported: false, reason: err.code };
        // anything else concerns one file only
      }
    }
  }

  // a store file no style uses any more (its style was deleted) is given back to the disk
  for (const { p } of storeEntries) {
    try {
      if (fs.statSync(p).nlink === 1) {
        fs.rmSync(p, { force: true });
        result.pruned++;
      }
    } catch {}
  }
  return result;
};

/** How much disk the store's files take, each counted once. */
export const storeSize = (storeDir) => {
  let bytes = 0;
  let files = 0;
  try {
    for (const sub of fs.readdirSync(storeDir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      for (const name of fs.readdirSync(path.join(storeDir, sub.name))) {
        try {
          bytes += fs.statSync(path.join(storeDir, sub.name, name)).size;
          files++;
        } catch {}
      }
    }
  } catch {}
  return { bytes, files };
};
