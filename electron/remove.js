// Deleting a project's files on Windows, done properly.
//
// A project is a folder this app may still be holding open: a preview server watching it, an agent writing in
// it, a render reading frames out of it. Windows refuses to delete a file that any program has open, and
// administrator rights do not change that — a lock is a lock. So the order matters:
//
//   1. let go of it ourselves: close the preview, stop the agent, cancel its jobs;
//   2. try the recycle bin, then try again: a virus scan or the search indexer holds a file for a second or two;
//   3. if what stopped us was permission rather than a lock, ask Windows for administrator rights once and
//      delete with those (this is the prompt the person sees);
//   4. if something outside this app still holds a file, name that file instead of failing quietly.
//
// Nothing here deletes outside the person's projects folder, whatever it is asked to remove.
import { shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cancelJob, listJobs } from "./jobs.js";
import { log } from "./log.js";
import { IS_WIN, projectsRoot } from "./paths.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Inside the projects folder, and not the folder itself. */
export const insideProjects = (target) => {
  const root = path.resolve(projectsRoot());
  const t = path.resolve(target);
  return t !== root && t.startsWith(root + path.sep);
};

/**
 * Let go of everything this app holds in one project, so its files can be deleted.
 * Called before the kit is asked to remove the project, and again before a retry.
 */
export const releaseProject = async (projectId, { closePreview, stopMessage }) => {
  try {
    closePreview(projectId);
  } catch {}
  try {
    stopMessage(projectId);
  } catch {}
  for (const j of listJobs()) {
    if (j.status !== "running") continue;
    if (j.meta?.project === projectId || String(j.key || "").includes(projectId)) {
      cancelJob(j.id);
      log(`remove: cancelled the job "${j.title}" so the project can be deleted`);
    }
  }
  await wait(600); // the processes need a moment to close their files
};

/** The first file in there that another program still has open, or "" if none has. */
export const heldFile = (dir) => {
  const look = (d, depth) => {
    if (depth > 6) return "";
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return "";
    }
    for (const e of entries) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) {
        const found = look(full, depth + 1);
        if (found) return found;
        continue;
      }
      try {
        fs.closeSync(fs.openSync(full, "r+")); // opening for writing is what deleting needs
      } catch (err) {
        if (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES") return full;
      }
    }
    return "";
  };
  return look(dir, 0);
};

/** Delete these paths with administrator rights. Windows shows its own prompt; nothing is deleted if it is refused. */
const deleteAsAdmin = (targets) =>
  new Promise((resolve) => {
    if (!IS_WIN) return resolve(false);
    const listFile = path.join(os.tmpdir(), `kov-remove-${Date.now()}.txt`);
    const script = path.join(os.tmpdir(), `kov-remove-${Date.now()}.ps1`);
    fs.writeFileSync(listFile, targets.join("\n"), "utf8");
    // The elevated script deletes only what is listed, and only under the projects folder it is given.
    fs.writeFileSync(
      script,
      [
        `$root = ${JSON.stringify(path.resolve(projectsRoot()))}`,
        `foreach ($p in Get-Content -LiteralPath ${JSON.stringify(listFile)}) {`,
        `  if (-not $p) { continue }`,
        `  $full = [IO.Path]::GetFullPath($p)`,
        `  if (-not $full.StartsWith($root + [IO.Path]::DirectorySeparatorChar)) { continue }`,
        `  Remove-Item -LiteralPath $full -Recurse -Force -ErrorAction SilentlyContinue`,
        `}`,
      ].join("\n"),
      "utf8",
    );
    log("remove: asking Windows for administrator rights to delete the rest");
    const args = [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `Start-Process -FilePath powershell -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script}'`,
    ];
    const child = spawn("powershell", args, { windowsHide: true });
    child.on("error", () => resolve(false));
    child.on("close", (code) => {
      fs.rmSync(script, { force: true });
      fs.rmSync(listFile, { force: true });
      resolve(code === 0); // a refused prompt makes PowerShell exit non-zero
    });
  });

/**
 * Remove one path for good: the recycle bin first, so it can be put back, then a plain delete, then the same
 * with administrator rights. Returns what happened, so the person can be told something true.
 */
export const removePath = async (target) => {
  if (!fs.existsSync(target)) return { ok: true, how: "gone" };
  if (!insideProjects(target)) return { ok: false, how: "outside", error: "That folder is not inside your projects folder, so the app will not delete it." };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await shell.trashItem(target);
      return { ok: true, how: "trash" };
    } catch {
      await wait(400 * (attempt + 1));
    }
  }

  // Node retries EBUSY and EPERM on Windows by itself, which covers a scan that is nearly finished
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 6, retryDelay: 350 });
    return { ok: true, how: "deleted" };
  } catch (err) {
    if (err.code !== "EPERM" && err.code !== "EACCES" && err.code !== "EBUSY") return { ok: false, how: "failed", error: err.message };

    const held = heldFile(target);
    if (held && err.code === "EBUSY") {
      return {
        ok: false,
        how: "held",
        error: `Another program still has a file of this project open: ${held}. Close it — a video player, Blender, or a File Explorer window inside the folder — and delete the project again.`,
      };
    }

    if (await deleteAsAdmin([target])) {
      if (!fs.existsSync(target)) return { ok: true, how: "admin" };
      return { ok: false, how: "held", error: `Even with administrator rights a file of this project could not be deleted${held ? `: ${held}` : ""}. Something still has it open.` };
    }
    return { ok: false, how: "refused", error: "Windows did not give the app permission to delete these files, so nothing was deleted." };
  }
};
