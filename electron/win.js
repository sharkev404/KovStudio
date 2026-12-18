// What is different on Windows, in one place and free of Electron, so that every function here can be checked on a
// Mac: dev/win-check.mjs runs them against files and answers that look like a Windows computer's. Nobody on the
// project has a Windows machine, so nothing in this file may depend on being tried by hand.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ON_WINDOWS = process.platform === "win32";
const SHIM = /\.(cmd|bat)$/i;
const system32 = (name) => path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", name);

/** Windows' own program for stopping a process and everything it started. By full name: PATH can be anything. */
export const TASKKILL = system32("taskkill.exe");

/** One argument, quoted the way a Windows program expects to find it on its command line. */
export const winQuote = (a) => {
  const s = String(a);
  if (s !== "" && /^[\w\-/\\:.=@+,]+$/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
};

// what npm writes into a command's .cmd file: … "%dp0%\node_modules\<package>\<file>" %*
const SHIM_EXE = /"%~?dp0%?[\\/]?([^"%\r\n]+?\.exe)"\s+%\*/i;
const SHIM_JS = /"%~?dp0%?[\\/]?([^"%\r\n]+?\.(?:c|m)?js)"\s+%\*/i;

/**
 * What to start in place of a ".cmd" file.
 *
 * On Windows, anything installed through npm (npm and npx themselves, a Claude Code or Codex that came from npm) is
 * a small .cmd file that starts Node with a script. Node refuses to start a .cmd directly, and sending it through
 * the command shell splits every path at its spaces ("…\My Videos\…", "C:\Program Files\…") and trips over
 * the quotes and brackets in a long instruction text. So the .cmd is replaced by what it would have run: node.exe
 * with the script, or the .exe it points at. Everything else is returned as it came.
 *
 *   direct("C:\\…\\npm.cmd", ["install"])  →  { file: "C:\\…\\node.exe", args: ["C:\\…\\npm-cli.js", "install"] }
 *
 * `find` looks a program up by name (proc.js passes its `which`). A .cmd of a kind not known here still runs, through
 * the command shell with every argument quoted here; `verbatim` tells spawn to leave that line alone.
 */
export const direct = (cmd, args = [], { isWin = ON_WINDOWS, find = () => null } = {}) => {
  if (!isWin || !SHIM.test(cmd)) return { file: cmd, args };
  const dir = path.dirname(cmd);
  const name = path.basename(cmd).replace(SHIM, "").toLowerCase();
  const beside = path.join(dir, "node.exe");
  const node = () => (fs.existsSync(beside) ? beside : find("node"));
  // npm and npx, as they sit beside node.exe in every Node.js for Windows
  const own = { npm: "npm-cli.js", npx: "npx-cli.js" }[name];
  if (own) {
    const js = path.join(dir, "node_modules", "npm", "bin", own);
    const n = node();
    if (n && fs.existsSync(js)) return { file: n, args: [js, ...args] };
  }
  let text = "";
  try {
    text = fs.readFileSync(cmd, "utf8");
  } catch {}
  const target = (re) => {
    const m = text.match(re);
    return m ? path.join(dir, ...m[1].split(/[\\/]+/)) : null;
  };
  const exe = target(SHIM_EXE);
  if (exe && fs.existsSync(exe)) return { file: exe, args };
  const js = target(SHIM_JS);
  const n = js && fs.existsSync(js) ? node() : null;
  if (n) return { file: n, args: [js, ...args] };
  const line = [`"${cmd}"`, ...args.map(winQuote)].join(" ");
  return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
};

/** The folders in the answer of `reg query <key> /v Path`, with %NAME% parts filled in from the environment. */
export const pathFromReg = (text, env = process.env) => {
  const m = String(text || "").match(/^\s*Path\s+REG_(?:EXPAND_)?SZ\s+(.*)$/im);
  if (!m) return [];
  const get = (k) => {
    const hit = Object.keys(env).find((n) => n.toLowerCase() === k.toLowerCase());
    return hit ? env[hit] : null;
  };
  return m[1]
    .trim()
    .split(";")
    .map((d) => d.trim().replace(/%([^%;]+)%/g, (all, k) => get(k) ?? all))
    .filter((d) => d && !d.includes("%"));
};

let saved = { at: 0, dirs: [] };
/**
 * The PATH as Windows has it saved right now. A running program keeps the PATH it was started with, so a tool whose
 * installer added its folder a minute ago (Codex, Git, Node's own installer) would stay invisible until the app is
 * restarted. Asked at most twice a minute; empty on a Mac.
 */
export const savedPathDirs = () => {
  if (!ON_WINDOWS) return [];
  if (Date.now() - saved.at < 30000) return saved.dirs;
  const dirs = [];
  for (const key of ["HKCU\\Environment", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"]) {
    try {
      const r = spawnSync(system32("reg.exe"), ["query", key, "/v", "Path"], { encoding: "utf8", windowsHide: true, timeout: 4000 });
      if (r.status === 0) dirs.push(...pathFromReg(r.stdout));
    } catch {}
  }
  saved = { at: Date.now(), dirs };
  return dirs;
};

/**
 * Git for Windows' bash.exe, or null. Claude Code on Windows runs its commands through it, and with PowerShell
 * when it cannot find it; the member's own CLAUDE_CODE_GIT_BASH_PATH wins when it names a file that exists.
 * `git` is the full path of git.exe when one was found on the PATH.
 */
export const findGitBash = ({ env = process.env, exists = fs.existsSync, git = null } = {}) => {
  const get = (k) => {
    const hit = Object.keys(env).find((n) => n.toLowerCase() === k.toLowerCase());
    return hit ? env[hit] : null;
  };
  const own = get("CLAUDE_CODE_GIT_BASH_PATH");
  if (own && exists(own)) return own;
  const W = path.win32;
  const candidates = [];
  for (const k of ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"]) if (get(k)) candidates.push(W.join(get(k), "Git", "bin", "bash.exe"));
  if (get("LOCALAPPDATA")) candidates.push(W.join(get("LOCALAPPDATA"), "Programs", "Git", "bin", "bash.exe"));
  if (get("USERPROFILE")) candidates.push(W.join(get("USERPROFILE"), "scoop", "apps", "git", "current", "bin", "bash.exe"));
  if (git) {
    // git.exe is in …\Git\cmd, …\Git\bin or …\Git\mingw64\bin
    const d = W.dirname(git);
    candidates.push(W.join(d, "..", "bin", "bash.exe"), W.join(d, "bash.exe"), W.join(d, "..", "..", "bin", "bash.exe"));
  }
  return candidates.find((p) => exists(p)) || null;
};

/** A folder name Windows accepts: its old device names (con, nul, com1 …) get a suffix. It changes nothing else. */
export const safeFolderName = (name) => (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(String(name)) ? `${name}-film` : name);

/**
 * The same text with every way of writing the folder `ws` turned into the way Windows itself writes it.
 * The AI works in Git's shell there and may name a file as C:/Users/…, /c/Users/… or c:\users\…; the app's own
 * tools write C:\Users\…. Used before looking for file names in what the AI printed. On a Mac: the text as it came.
 */
export const asNative = (text, ws, isWin = ON_WINDOWS) => {
  if (!isWin || !text || !/^[A-Za-z]:\\/.test(ws)) return text;
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const fwd = ws.replace(/\\/g, "/");
  const bash = `/${fwd[0].toLowerCase()}${fwd.slice(2)}`;
  let out = String(text);
  // only the folder's own spelling is turned; what follows it may keep its forward slashes, which Windows reads too
  for (const alt of [ws, fwd, bash]) out = out.replace(new RegExp(esc(alt), "gi"), () => ws);
  return out;
};

/** Is the file inside the folder? Windows does not tell upper from lower case in file names. */
export const isInside = (file, dir, isWin = ON_WINDOWS) => {
  const sep = isWin ? "\\" : path.sep;
  return isWin ? String(file).toLowerCase().startsWith(String(dir).toLowerCase() + sep) : String(file).startsWith(dir + sep);
};

/**
 * A small command file that runs one program in a window of its own and waits for a key at the end, and its path.
 * For a sign-in the person has to see: the window title says what it is.
 */
export const commandWindowFile = (dir, name, title, bin, args = []) => {
  const file = path.join(dir, name);
  const line = ["call", `"${bin}"`, ...args].join(" "); // "call": a .cmd started from a .cmd does not come back otherwise
  fs.writeFileSync(file, ["@echo off", `title ${title}`, "echo.", line, "echo.", "echo Done. You can close this window and go back to KovStudio.", "pause >nul", ""].join("\r\n"));
  return file;
};

/** Rename a folder, trying again for a few seconds: a virus scan or the search index can hold fresh files open. */
export const renameWithPatience = async (from, to, { tries = 6, wait = 500 } = {}) => {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      if (i >= tries || !["EPERM", "EBUSY", "EACCES", "ENOTEMPTY"].includes(err.code)) {
        if (err.code === "ENOENT") throw err;
        // the last resort copies it across (which also works between two disks), then drops the original
        fs.cpSync(from, to, { recursive: true });
        fs.rmSync(from, { recursive: true, force: true });
        return;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  }
};

// ── an installer run through Windows PowerShell ──────────────────────────────────────────────────────────
/** Put in front of the command: no progress display (it makes downloads many times slower in Windows PowerShell 5), and output written as UTF-8. */
export const PS_QUIET = "$ProgressPreference = 'SilentlyContinue'; try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { };";
/** An installer's line as a card shows it: without the check mark or emoji in front, or the "?" one of those turned into. */
export const plainLine = (line) =>
  String(line)
    .replace(/^\uFEFF/, "")
    .replace(/^\s*(?:\?|[^\x00-\x7F\p{L}\p{N}])+\s+/u, "");
