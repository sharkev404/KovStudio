// Finding and running command-line tools.
// An app opened from Finder or the Start menu gets a bare PATH, so we always search the usual install folders
// and the app's own runtime folder as well.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { IS_WIN, runtimeDir } from "./paths.js";
import { TASKKILL, direct, savedPathDirs } from "./win.js";

const home = os.homedir();

/** Folders searched for tools, most specific first. */
export const searchDirs = () => {
  const own = [runtimeDir("bin"), runtimeDir("node", "bin"), runtimeDir("node")];
  const usual = IS_WIN
    ? [
        path.join(home, ".local", "bin"),
        path.join(home, "AppData", "Roaming", "npm"),
        path.join(home, "AppData", "Local", "Microsoft", "WinGet", "Links"),
        path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs"),
      ]
    : ["/opt/homebrew/bin", "/usr/local/bin", path.join(home, ".local", "bin"), path.join(home, ".cargo", "bin"), "/usr/bin", "/bin"];
  const fromEnv = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  // on Windows also the PATH as it is saved now: a tool installed while the app is open is found without a restart
  return [...new Set([...own, ...usual, ...fromEnv, ...savedPathDirs()])];
};

/** PATH value for child processes, so tools started by tools are found too. */
export const childPath = () => searchDirs().join(path.delimiter);
export const childEnv = (extra = {}) => ({
  ...process.env,
  PATH: childPath(),
  // keep command-line tools quiet and private: no telemetry, no update nags, no colour codes in logs
  DO_NOT_TRACK: "1",
  HYPERFRAMES_TELEMETRY_DISABLED: "1",
  // the names HyperFrames itself reads (0.9.80): nothing reported, no update checks or self-updates, no offers to
  // install its skills. They hold for the commands the AI runs too, so "npx hyperframes …" in a chat stays private.
  HYPERFRAMES_NO_TELEMETRY: "1",
  HYPERFRAMES_NO_UPDATE_CHECK: "1",
  HYPERFRAMES_NO_AUTO_INSTALL: "1",
  HYPERFRAMES_SKIP_SKILLS: "1",
  NO_UPDATE_NOTIFIER: "1",
  NPM_CONFIG_UPDATE_NOTIFIER: "false",
  NPM_CONFIG_FUND: "false",
  NPM_CONFIG_AUDIT: "false",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
  // Python helpers read and write UTF-8 everywhere. On Windows Python would otherwise use the system's own code
  // page for files and for what it prints, and stop at the first arrow or accented letter.
  PYTHONUTF8: "1",
  PYTHONIOENCODING: "utf-8",
  ...extra,
});

/** Full path of a tool, or null. */
export const which = (name) => {
  const names = IS_WIN && !/\.(exe|cmd|bat)$/i.test(name) ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
  for (const dir of searchDirs()) {
    for (const n of names) {
      const p = path.join(dir, n);
      try {
        if (fs.statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return null;
};

/** Blender's program file, or null. Blender is an app, not a command, so it is looked for where it installs. */
export const findBlender = () => {
  if (process.env.BLENDER && fs.existsSync(process.env.BLENDER)) return process.env.BLENDER;
  // the copy the app installed into its own runtime folder (system.js → installers.blender), then the usual places
  const own = process.platform === "darwin" ? runtimeDir("blender", "Blender.app", "Contents", "MacOS", "Blender") : runtimeDir("blender", IS_WIN ? "blender.exe" : "blender");
  if (fs.existsSync(own)) return own;
  const onPath = which("blender");
  if (onPath) return onPath;
  const candidates = [];
  if (process.platform === "darwin") candidates.push("/Applications/Blender.app/Contents/MacOS/Blender", path.join(home, "Applications", "Blender.app", "Contents", "MacOS", "Blender"));
  else if (IS_WIN) {
    for (const base of [process.env.ProgramFiles || "C:\\Program Files", process.env["ProgramFiles(x86)"] || ""].filter(Boolean)) {
      const dir = path.join(base, "Blender Foundation");
      try {
        for (const d of fs.readdirSync(dir).sort().reverse()) candidates.push(path.join(dir, d, "blender.exe"));
      } catch {}
    }
  } else candidates.push("/usr/bin/blender", "/snap/bin/blender", path.join(home, "blender", "blender"));
  return candidates.find((p) => fs.existsSync(p)) || null;
};

/**
 * What `spawn` should really start for a tool: the tool itself, or, for a Windows ".cmd" file, the program that
 * file would run (see `direct` in win.js). Use it for every tool whose path came from `which`.
 */
export const startable = (cmd, args = []) => direct(cmd, args, { isWin: IS_WIN, find: which });

/** Stop a process and everything it started. */
export const killTree = (child, signal = "SIGTERM") => {
  try {
    if (IS_WIN) spawn(TASKKILL, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else child.kill(signal);
  } catch {}
};

/**
 * Run a tool and stream its output line by line.
 * Resolves with { code, lines } and never rejects on a non-zero exit: the caller decides what a failure means.
 */
export const run = (cmd, args = [], { cwd, env, exactEnv, onLine, signal, keep = 400 } = {}) =>
  new Promise((resolve) => {
    let child;
    const lines = [];
    const push = (line, stream) => {
      if (lines.length >= keep) lines.shift();
      lines.push(line);
      try {
        onLine?.(line, stream);
      } catch {}
    };
    try {
      // exactEnv is used as it is; env is added on top of the usual child environment
      const s = startable(cmd, args);
      child = spawn(s.file, s.args, { cwd, env: exactEnv || childEnv(env), windowsVerbatimArguments: !!s.verbatim, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      resolve({ code: -1, lines: [String(err.message || err)], error: err });
      return;
    }
    const kill = () => killTree(child);
    if (signal) {
      if (signal.aborted) kill();
      else signal.addEventListener("abort", kill, { once: true });
    }
    readline.createInterface({ input: child.stdout }).on("line", (l) => push(l, "out"));
    readline.createInterface({ input: child.stderr }).on("line", (l) => push(l, "err"));
    child.on("error", (err) => resolve({ code: -1, lines: [...lines, String(err.message || err)], error: err }));
    child.on("close", (code, sig) => resolve({ code: code ?? -1, signal: sig, lines, cancelled: !!signal?.aborted }));
  });

/** Run a tool and return what it printed. For quick questions such as a version number. */
export const capture = async (cmd, args = [], { cwd, env, exactEnv, timeout = 15000 } = {}) => {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeout);
  const out = [];
  const err = [];
  const r = await run(cmd, args, { cwd, env, exactEnv, signal: ac.signal, onLine: (l, s) => (s === "out" ? out : err).push(l) });
  clearTimeout(t);
  return { code: r.code, stdout: out.join("\n"), stderr: err.join("\n"), timedOut: ac.signal.aborted };
};

/** First line a tool prints for its version flag, or null when it cannot run. */
export const version = async (cmd, args = ["--version"], timeout = 8000) => {
  const r = await capture(cmd, args, { timeout });
  if (r.code !== 0) return null;
  return (r.stdout || r.stderr).split("\n")[0].trim() || "found";
};
