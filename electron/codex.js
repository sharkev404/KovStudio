// Codex: the member's own OpenAI Codex, as a second engine next to Claude.
// The same promise as with Claude: the app never signs anyone in and never touches a password, token or key.
// It finds the member's own Codex program (it also comes inside the ChatGPT desktop app), asks it whether it is
// signed in, and runs it, unmodified, in its documented non-interactive mode (`codex exec --json`) inside the
// style's folder. Signing in happens in Codex itself and the member's browser, on their own ChatGPT plan.
//
// What a run is allowed: Codex's own sandbox is on (it may write inside the style's folder and use the network,
// which the kits' tools need), it never stops to ask, and the member's personal Codex extras (their own
// connectors, plugins, computer use, memories, rules) are left out of video chats.
import { shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { startJob } from "./jobs.js";
import { log } from "./log.js";
import { IS_MAC, IS_WIN } from "./paths.js";
import { capture, childEnv, run, startable, which } from "./proc.js";
import { PS_QUIET, TASKKILL, commandWindowFile, plainLine } from "./win.js";
import { store } from "./store.js";
import { app } from "electron";

/** Environment for Codex: the member's own sign-in decides, never a stray key from this app's environment. */
export const codexEnv = () => {
  const env = childEnv();
  for (const k of Object.keys(env)) if (/^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|OPENAI_ORG_ID|CLAUDECODE)$/.test(k) || /^CLAUDE_CODE_/.test(k)) delete env[k];
  return env;
};

/** Where Codex lives when it came with a desktop app and is not a command of its own. */
const BUNDLED = IS_MAC
  ? ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex", "/Applications/Codex.app/Contents/Resources/codex", path.join(os.homedir(), "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "bin", "codex")]
  : [];

export const findCodex = () => {
  if (!app.isPackaged && process.env.RAS_CODEX_BIN) return process.env.RAS_CODEX_BIN; // test stand-in
  const custom = store.get("codexPath", "");
  if (custom && fs.existsSync(custom)) return custom;
  return which("codex") || BUNDLED.find((p) => fs.existsSync(p)) || null;
};

let lastStatus = null;

/** Is Codex on this computer, and is it signed in? */
export const codexStatus = async ({ quick = false } = {}) => {
  const bin = findCodex();
  if (!bin) return (lastStatus = { installed: false, loggedIn: false, checkedAt: Date.now() });
  const ver = quick && lastStatus?.version ? { stdout: lastStatus.version } : await capture(bin, ["--version"], { timeout: 15000, exactEnv: codexEnv() });
  // `codex login status` exits 0 when credentials are present and says how the member signed in
  const st = await capture(bin, ["login", "status"], { timeout: 20000, exactEnv: codexEnv() });
  const said = `${st.stdout}\n${st.stderr}`;
  const method = /not logged in|not signed in|no credentials/i.test(said) ? "none" : /chatgpt/i.test(said) ? "chatgpt" : /api key|apikey/i.test(said) ? "api_key" : st.code === 0 ? "other" : "none";
  lastStatus = {
    installed: true,
    path: bin,
    version: (ver.stdout.split("\n")[0] || "").replace(/^codex(-cli)?\s*/i, "").trim() || null,
    loggedIn: st.code === 0 && method !== "none",
    method,
    // signed in with a key instead of a ChatGPT plan: every build is billed as API usage
    billedAsApi: st.code === 0 && method === "api_key",
    fromApp: BUNDLED.includes(bin),
    checkedAt: Date.now(),
  };
  return lastStatus;
};
export const lastCodexStatus = () => lastStatus;

const signInUrl = (line) => {
  const m = line.match(/https:\/\/[^\s]+/);
  if (!m) return null;
  try {
    const host = new URL(m[0]).hostname;
    return /(^|\.)(openai\.com|chatgpt\.com)$/.test(host) ? m[0] : null;
  } catch {
    return null;
  }
};

/**
 * Start Codex's own sign-in. Codex opens the member's browser; the member approves there with their ChatGPT
 * account. The app only starts the command and waits for `login status` to turn green.
 */
export const codexLogin = () => {
  const bin = findCodex();
  if (!bin) throw new Error("Codex is not on this computer yet.");
  const { job, existing } = startJob({ kind: "codex-login", key: "codex:login", title: "Signing in to Codex" });
  if (existing) return job.id;
  (async () => {
    const ac = new AbortController();
    job.signal.addEventListener("abort", () => ac.abort(), { once: true });
    let finished = false;
    const child = run(bin, ["login"], {
      exactEnv: codexEnv(),
      signal: ac.signal,
      onLine: (line) => {
        const url = signInUrl(line);
        if (url) job.meta({ url });
        else if (line.trim()) job.log(line.trim());
      },
    }).then((r) => {
      finished = true;
      return r;
    });
    job.log("Your browser opens ChatGPT's sign-in page. Approve it there, then come back.");
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline && !job.signal.aborted) {
      await new Promise((r) => setTimeout(r, 3000));
      const s = await codexStatus({ quick: true });
      if (s.loggedIn) {
        ac.abort();
        log("codex: signed in");
        return job.finish(s);
      }
      if (finished) break;
    }
    ac.abort();
    await child;
    if (job.signal.aborted) return job.cancelled();
    const s = await codexStatus();
    if (s.loggedIn) return job.finish(s);
    job.fail("The sign-in did not finish.", "Try again, or use “Sign in from Terminal”, which runs Codex's own sign-in in a window of its own.");
  })();
  return job.id;
};

/** The same sign-in, in the member's own terminal window. */
export const codexLoginInTerminal = () => {
  const bin = findCodex();
  if (!bin) throw new Error("Codex is not on this computer yet.");
  if (IS_WIN) {
    const file = commandWindowFile(os.tmpdir(), "ras-sign-in-codex.cmd", "KovStudio - Sign in to Codex", bin, ["login"]);
    spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", "start", "", file], { detached: true, windowsHide: false, stdio: "ignore" }).unref();
  } else {
    const file = path.join(os.tmpdir(), "Sign in to Codex.command");
    fs.writeFileSync(file, `#!/bin/bash\nclear\necho "Signing in to Codex (for KovStudio)"\necho\n"${bin}" login\necho\necho "Done. You can close this window and go back to KovStudio."\n`, { mode: 0o755 });
    spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
  }
  return true;
};

/** Install Codex with OpenAI's own installer (into the member's home folder, no admin password). */
export const installCodex = () => {
  const { job, existing } = startJob({ kind: "codex-install", key: "codex:install", title: "Installing Codex" });
  if (existing) return job.id;
  (async () => {
    // the same care as for Claude Code's installer (claude.js): say how long it takes, no "?" where a mark was
    job.log("Downloading Codex from chatgpt.com. This takes about a minute…");
    const say = (l) => job.log(plainLine(l));
    const r = IS_WIN
      ? await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `${PS_QUIET} irm https://chatgpt.com/codex/install.ps1 | iex`], { signal: job.signal, onLine: say })
      : await run("/bin/bash", ["-c", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"], { signal: job.signal, onLine: say });
    if (job.signal.aborted) return job.cancelled();
    job.log("Checking that Codex runs…");
    const s = await codexStatus();
    if (r.code === 0 && s.installed) return job.finish(s);
    job.fail("Codex could not be installed.", "Check your internet connection and try again. Installing the ChatGPT desktop app also brings Codex with it.");
  })();
  return job.id;
};

// ── running Codex in a style's folder ─────────────────────────────────────────────────────────────────────────
// Codex's sandbox lets a run write only inside the style's folder (and the temp folder). The kits' tools also keep
// downloads in a few cache folders in the member's home (Python packages for uv, the render browser, the speech
// model, npm, Blender's settings): a run may write there too, and nowhere else.
const cacheDirs = () => {
  const home = os.homedir();
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const roaming = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const list = IS_WIN
    ? [path.join(home, ".cache"), path.join(local, "uv"), path.join(roaming, "uv"), path.join(local, "npm-cache"), path.join(home, ".hyperframes"), path.join(roaming, "Blender Foundation")]
    : [path.join(home, ".cache"), path.join(home, ".local", "share", "uv"), path.join(home, ".npm"), path.join(home, ".hyperframes"), ...(IS_MAC ? [path.join(home, "Library", "Caches"), path.join(home, "Library", "Application Support", "Blender")] : [path.join(home, ".config", "blender")])];
  return list.filter((d) => fs.existsSync(d));
};
// The member's personal Codex extras stay out of video chats.
const FEATURES_OFF = ["apps", "plugins", "browser_use", "computer_use", "hooks", "memories"];

const running = new Map(); // key (project id) → { child, stop() }
export const isCodexRunning = (key) => running.has(key);
export const anyCodexRunning = () => running.size > 0;
export const stopCodex = (key) => {
  const r = running.get(key);
  if (!r) return false;
  r.stop();
  return true;
};

const friendlyFailure = (text) => {
  const t = String(text || "");
  if (/not logged in|not signed in|401|unauthorized|login required|no credentials/i.test(t)) return { code: "signed_out", message: "Codex is not signed in. Connect it, then send your message again." };
  if (/usage limit|rate.?limit|quota|too many requests|429|limit reached/i.test(t)) return { code: "limit", message: "Your ChatGPT plan has reached its Codex usage limit for now. Your work is saved. Send “continue” once the limit resets." };
  if (/ENOTFOUND|ECONNRESET|network|fetch failed|offline|stream disconnected|timed out/i.test(t)) return { code: "network", message: "Codex could not be reached. Check your internet connection and send your message again." };
  return { code: "error", message: t.split("\n")[0].slice(0, 300) || "Codex stopped unexpectedly." };
};

/** Kits keep their skills where Claude Code looks for them. Codex looks in .agents/skills: point that at the same folder. */
const shareSkills = (cwd) => {
  try {
    const from = path.join(cwd, ".claude", "skills");
    const to = path.join(cwd, ".agents", "skills");
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(IS_WIN ? from : path.join("..", ".claude", "skills"), to, IS_WIN ? "junction" : "dir");
  } catch (err) {
    log(`codex: could not link the kit's skills (${err.code || err.message})`);
  }
};

/**
 * Run one request. Events are handed to `onEvent` in the same shape as Claude's (see claude.js), so the chat does
 * not care which engine answered. Codex reports whole messages and steps, not word-by-word text.
 */
export const runCodex = ({ key, cwd, prompt, sessionId, appendSystem, model, effort, images = [], helpers = false, onEvent }) =>
  new Promise((resolve) => {
    const bin = findCodex();
    if (!bin) {
      const failure = { code: "missing", message: "Codex is not on this computer yet." };
      onEvent({ type: "done", ok: false, failure });
      return resolve({ ok: false, failure });
    }
    shareSkills(cwd);
    const args = ["exec", "--json", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules", "-C", cwd, "-s", "workspace-write", "-c", 'approval_policy="never"', "-c", "sandbox_workspace_write.network_access=true"];
    for (const d of cacheDirs()) args.push("--add-dir", d);
    for (const f of FEATURES_OFF) args.push("-c", `features.${f}=false`);
    if (!helpers) args.push("-c", "features.multi_agent=false"); // helper agents only when the person approved them for this video
    if (appendSystem) args.push("-c", `developer_instructions=${JSON.stringify(appendSystem)}`);
    if (model) args.push("-m", model);
    if (effort) args.push("-c", `model_reasoning_effort=${JSON.stringify(effort)}`);
    for (const img of images.slice(0, 8)) if (/\.(png|jpe?g|webp|gif)$/i.test(img)) args.push("-i", img); // pictures the member attached
    if (sessionId) args.push("resume", sessionId);
    args.push("-"); // the request is read from stdin

    let child;
    const started = Date.now();
    try {
      const s = startable(bin, args); // a Codex that came from npm is a .cmd file on Windows: never through the command shell
      child = spawn(s.file, s.args, { cwd, env: codexEnv(), windowsVerbatimArguments: !!s.verbatim, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      const failure = friendlyFailure(err.message);
      onEvent({ type: "done", ok: false, failure });
      return resolve({ ok: false, failure });
    }
    let stopped = false;
    let session = sessionId || null;
    let usage = null;
    let ok = false;
    let lastText = "";
    let failed = null;
    const errLines = [];
    const open = new Set(); // steps announced as started
    const stop = () => {
      stopped = true;
      try {
        if (IS_WIN) spawn(TASKKILL, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else {
          child.kill("SIGINT");
          setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 4000);
        }
      } catch {}
    };
    running.set(key, { child, stop });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);

    // a step, in the chat's own terms: the same names Claude's tools have, so the chat words them the same way
    const stepOf = (it) => {
      if (it.type === "command_execution") return { name: "Bash", input: { command: String(it.command || "").replace(/^\/bin\/(?:ba|z)?sh -lc '([\s\S]*)'$/, "$1") } };
      if (it.type === "file_change") {
        const c = (it.changes || [])[0] || {};
        return { name: c.kind === "add" ? "Write" : "Edit", input: { file_path: c.path || "" } };
      }
      if (it.type === "web_search") return { name: "WebSearch", input: { query: it.query || "" } };
      if (it.type === "mcp_tool_call") return { name: `mcp__${it.server}__${it.tool}`, input: it.arguments || {} };
      if (it.type === "collab_tool_call") return { name: "Agent", input: { description: String(it.prompt || "working on a part").slice(0, 80) } };
      return null;
    };
    const resultOf = (it) => {
      if (it.type === "command_execution") return { text: it.aggregated_output || "", isError: it.status === "failed" || it.status === "declined" || (typeof it.exit_code === "number" && it.exit_code !== 0) };
      if (it.type === "file_change") return { text: (it.changes || []).map((c) => `${c.kind} ${c.path}`).join("\n"), isError: it.status === "failed" };
      if (it.type === "mcp_tool_call") return { text: it.error?.message || "", isError: !!it.error };
      return { text: "", isError: it.status === "failed" };
    };

    const handle = (m) => {
      if (m.type === "thread.started") {
        session = m.thread_id || session;
        return onEvent({ type: "init", sessionId: session, model: model || null });
      }
      if (m.type === "turn.started") return onEvent({ type: "phase", phase: "thinking" });
      if (m.type === "turn.completed") {
        ok = true;
        const u = m.usage || {};
        usage = { input_tokens: Math.max(0, (u.input_tokens || 0) - (u.cached_input_tokens || 0)), cache_read_input_tokens: u.cached_input_tokens || 0, cache_creation_input_tokens: u.cache_write_input_tokens || 0, output_tokens: u.output_tokens || 0 };
        return;
      }
      if (m.type === "turn.failed" || m.type === "error") {
        failed = m.error?.message || m.message || "Codex stopped.";
        return;
      }
      if (!m.type?.startsWith("item.") || !m.item) return;
      const it = m.item;
      const done = m.type === "item.completed";
      if (it.type === "agent_message") {
        if (done && it.text?.trim()) {
          lastText = it.text;
          onEvent({ type: "text", text: it.text });
          onEvent({ type: "phase", phase: "thinking" });
        } else if (!done) onEvent({ type: "phase", phase: "writing" });
        return;
      }
      if (it.type === "reasoning") {
        onEvent({ type: "phase", phase: "thinking" });
        if (it.text?.trim()) onEvent({ type: "thought_delta", text: `\n${it.text.replace(/\*\*/g, "").trim()}` }); // Codex shares a short summary of its thinking
        return;
      }
      if (it.type === "todo_list") {
        return onEvent({ type: "tool", id: it.id, name: "TodoWrite", input: { todos: (it.items || []).map((x) => ({ content: x.text, status: x.completed ? "completed" : "pending" })) } });
      }
      if (it.type === "error") {
        errLines.push(String(it.message || ""));
        return;
      }
      const step = stepOf(it);
      if (!step) return;
      if (!open.has(it.id)) {
        open.add(it.id);
        onEvent({ type: "tool", id: it.id, ...step });
      }
      if (done) {
        const r = resultOf(it);
        onEvent({ type: "tool_result", id: it.id, text: r.text, isError: r.isError });
      }
    };

    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      if (!line.trim()) return;
      try {
        handle(JSON.parse(line));
      } catch {
        errLines.push(line);
      }
    });
    readline.createInterface({ input: child.stderr }).on("line", (line) => {
      if (line.trim()) errLines.push(line);
      if (errLines.length > 60) errLines.shift();
    });

    let ended = false;
    const finish = (code) => {
      if (ended) return;
      ended = true;
      running.delete(key);
      const good = ok && !failed && code === 0;
      const summary = { ok: good, stopped, sessionId: session, text: lastText, cost: null, usage, turns: null, durationMs: Date.now() - started, failure: null };
      if (!good && !stopped) {
        summary.failure = friendlyFailure(failed || errLines.slice(-8).join("\n") || `Codex ended with code ${code}.`);
        log(`codex: run failed (${summary.failure.code})`);
      }
      onEvent({ type: "done", ...summary });
      resolve(summary);
    };
    child.on("error", (err) => {
      errLines.push(String(err.message || err));
      finish(-1);
    });
    child.on("close", finish);
  });

export const openChatGptPlans = () => shell.openExternal("https://chatgpt.com/pricing");
