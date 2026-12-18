// Where things live on the member's computer.
//   userData      the app's private data folder (settings, logs, runtime tools). On a Mac it is the usual one in
//                 Application Support; on Windows it is <user folder>\.kovstudio, set in main.js before anything
//                 asks for it (win-data.js says why)
//   projectsRoot  a visible folder in the member's home: one sub-folder per installed style, films inside it
import { app } from "electron";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const IS_WIN = process.platform === "win32";
export const IS_MAC = process.platform === "darwin";
export const isPackaged = () => app.isPackaged;
/** Window icon for Windows and Linux. A Mac shows the app's own icon in the Dock instead. */
export const WINDOW_ICON = IS_MAC ? undefined : path.join(APP_ROOT, "assets", IS_WIN ? "icon.ico" : "logo.png");

/** Files shipped with the app (styles, the built interface). In a packaged build they sit in Resources. */
export const resource = (...p) => path.join(app.isPackaged ? process.resourcesPath : APP_ROOT, ...p);

export const ensureDir = (dir) => {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

export const userData = (...p) => path.join(app.getPath("userData"), ...p);
export const runtimeDir = (...p) => path.join(ensureDir(userData("runtime")), ...p);
export const logsDir = () => ensureDir(userData("logs"));

let projectsRootOverride = null;
export const setProjectsRoot = (dir) => {
  projectsRootOverride = dir || null;
};
/**
 * The folder the person sees: one sub-folder per installed style, videos inside it. Kept out of Documents so
 * macOS never asks for folder access. Settings → Folders moves it (the choice is kept in the settings file and
 * applied in main.js before anything reads a path); KOV_PROJECTS_ROOT overrides it in a development run.
 */
// A folder of the app's own in the person's home. Where their work already lives somewhere else, Settings →
// Folders points the app at it and the choice is kept; this is only what a computer starts with.
export const defaultProjectsRoot = () => path.join(os.homedir(), "KovStudio");
export const projectsRoot = (...p) => path.join(ensureDir((!app.isPackaged && process.env.KOV_PROJECTS_ROOT) || projectsRootOverride || defaultProjectsRoot()), ...p);
