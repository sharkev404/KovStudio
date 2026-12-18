// Where the speech model is on this computer, and whether all of it is there.
// Electron-free, so it is checked by itself: node dev/speech-check.mjs
//
// The model is fetched by Hugging Face's library (through faster-whisper), which keeps it in its own cache: one
// folder per model, holding `snapshots/<version>/model.bin`. That entry is a link, and where it leads changed:
//
//   older library   snapshots/<v>/model.bin → the model's own blobs/<hash>              (the 1.5 GB file)
//   newer library   snapshots/<v>/model.bin → the model's own blobs/<hash> → hub/blobs/<xx>/<hash>
//                   (a store shared by all models; seen with huggingface_hub 2.5, November 2026)
//
// So with a newer library the model's own folder weighs about 2 MB with a complete model behind it. Versions up
// to 0.1.5 measured that folder, found it too small, and never showed transcription as set up, however often the
// set-up succeeded. The rule since: never judge by a folder's size, ask for the model file itself. `statSync`
// follows the links to the real file, whichever way they lead, and reads a plain copy (Windows without links) too.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** The library's cache folder, by the library's own rules. */
export const hubDir = (env = process.env, home = os.homedir()) => env.HF_HUB_CACHE || env.HUGGINGFACE_HUB_CACHE || path.join(env.HF_HOME || path.join(env.XDG_CACHE_HOME || path.join(home, ".cache"), "huggingface"), "hub");

/** The model's own folder in that cache. */
export const modelDir = (model, env, home) => path.join(hubDir(env, home), `models--Systran--faster-whisper-${model}`);

/** Size of the model file in one snapshot folder, 0 when it is not there (a link whose file is gone counts as not there). */
export const snapshotSize = (dir) => {
  try {
    return fs.statSync(path.join(dir, "model.bin")).size;
  } catch {
    return 0;
  }
};

/**
 * Size of the model file on this computer, 0 when there is none.
 * `known` is the snapshot folder the speech software itself named at set-up, when it did: it is looked at first,
 * so a cache kept somewhere this file does not know about is still found.
 */
export const modelFileSize = (model, { known = null, env, home } = {}) => {
  let best = known ? snapshotSize(known) : 0;
  try {
    const snaps = path.join(modelDir(model, env, home), "snapshots");
    for (const s of fs.readdirSync(snaps)) best = Math.max(best, snapshotSize(path.join(snaps, s)));
  } catch {}
  return best;
};

/** Bytes of plain files under a folder. Only for the download meter: a download in progress is written into the model's own folder. */
export const dirSize = (dir) => {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) total += dirSize(p);
      else if (e.isFile()) total += fs.statSync(p).size;
    }
  } catch {}
  return total;
};

/** How much of the model is here, finished or still arriving: for the progress line while it downloads. */
export const modelBytesSoFar = (model, opts = {}) => Math.max(dirSize(modelDir(model, opts.env, opts.home)), modelFileSize(model, opts));
