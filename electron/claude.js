// Connect Claude.
// The app never signs anyone in to Claude and never touches a Claude password, token or key.
// It finds the member's own Claude Code on this computer, asks it whether it is signed in, and runs it
// (unmodified, in its documented headless mode) inside the film's folder. Signing in happens in Claude Code
// itself and the member's browser. Usage counts against the member's own Claude plan.
import { app, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { approverArgs } from "./approver.js";
import { startJob } from "./jobs.js";
import { log } from "./log.js";
import { IS_MAC, IS_WIN } from "./paths.js";
import { capture, childEnv, run, startable, which } from "./proc.js";
import { commandWindowFile, findGitBash, plainLine, PS_QUIET, TASKKILL } from "./win.js";
import { store } from "./store.js";

/** Environment for Claude Code: the member's own login decides, never a stray key from this app's environment. */
export const claudeEnv = () => {
  const env = childEnv();
  for (const k of Object.keys(env)) {
    // CLAUDE_CODE_GIT_BASH_PATH stays: on Windows it is the member's own word on where Git's shell is
    if (/^(ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|CLAUDE_CODE_OAUTH_TOKEN|CLAUDECODE)$/.test(k) || (/^CLAUDE_CODE_/.test(k) && k.toUpperCase() !== "CLAUDE_CODE_GIT_BASH_PATH")) delete env[k];
    // settings another Claude session leaves behind when the app is started from inside it (a terminal in Claude
    // Code, a development run): they change how connectors are loaded, and are not the member's own choices
    if (/^CLAUDE_AGENT_SDK_/.test(k) || /^(MCP_CONNECTION_NONBLOCKING|MCP_SERVER_CONNECTION_BATCH_SIZE)$/.test(k)) delete env[k];
  }
  // Claude Code on Windows runs its commands through Git's shell when it finds one (and with PowerShell when it
  // does not). Git installed somewhere unusual is found here and named for it.
  if (IS_WIN && !Object.keys(env).some((k) => k.toUpperCase() === "CLAUDE_CODE_GIT_BASH_PATH")) {
    const bash = findGitBash({ env, git: which("git") });
    if (bash) env.CLAUDE_CODE_GIT_BASH_PATH = bash;
  }
  return env;
};

// ── when the conversation is compacted ────────────────────────────────────────────────────────────────────────
// The conversation lives inside Claude Code, and Claude Code looks after its size itself: near the model's limit
// it compacts (writes a summary of the earlier part and carries on from that). The app keeps that system as it
// is and only says where the point lies: 950,000 tokens. Claude Code's own point on a model with a 1M-token window
// is about 967,000.
// Claude Code compacts at its "auto-compact window" less 20,000 tokens kept for the answer and 13,000 of margin,
// so the window handed over is 33,000 above the point. It never goes above the model's own window: a model with
// a smaller one keeps Claude Code's own, earlier point. Windows under 100,000 are ignored by Claude Code.
export const COMPACT_AT = 950_000;
const COMPACT_MARGIN = 33_000;
const compactAt = () => {
  const forTests = app.isPackaged ? 0 : Number(process.env.RAS_COMPACT_AT); // development runs bring the point down
  return forTests > 0 ? forTests : COMPACT_AT;
};
/** Environment for one request: the member's own login, and the app's compact point. */
// CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0: Claude Code starts helpers in the background and, at the end of a request,
// waits for them; by default it gives up after 10 minutes, which would cut a helper off in the middle of a long job.
const runEnv = () => ({ ...claudeEnv(), CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(compactAt() + COMPACT_MARGIN), CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: "0" });

export const findClaude = () => {
  if (!app.isPackaged && process.env.RAS_CLAUDE_BIN) return process.env.RAS_CLAUDE_BIN; // test stand-in
  const custom = store.get("claudePath", "");
  if (custom && fs.existsSync(custom)) return custom;
  return which("claude");
};

let lastStatus = null;

/** Is Claude Code installed, and is it signed in? */
export const claudeStatus = async ({ quick = false } = {}) => {
  const bin = findClaude();
  if (!bin) return (lastStatus = { installed: false, loggedIn: false, checkedAt: Date.now() });
  // quick: while waiting for a sign-in, ask only whether it is signed in yet
  const ver = quick && lastStatus?.version ? { stdout: lastStatus.version } : await capture(bin, ["--version"], { timeout: 15000, exactEnv: claudeEnv() });
  const st = await capture(bin, ["auth", "status", "--json"], { timeout: 20000, exactEnv: claudeEnv() });
  let info = {};
  try {
    info = JSON.parse(st.stdout.slice(st.stdout.indexOf("{")));
  } catch {}
  const method = info.authMethod || "none";
  const loggedIn = info.loggedIn === true || (info.loggedIn === undefined && method !== "none" && st.code === 0);
  lastStatus = {
    installed: true,
    path: bin,
    version: (ver.stdout.split("\n")[0] || "").replace(/\s*\(Claude Code\)/, "").trim() || null,
    loggedIn,
    method,
    // signed in with a key instead of a Claude plan: every build is billed as API credit
    billedAsApi: loggedIn && ["api_key", "api_key_helper"].includes(method),
    plan: info.subscriptionType || null,
    account: info.email || null,
    checkedAt: Date.now(),
  };
  return lastStatus;
};
export const lastClaudeStatus = () => lastStatus;

const signInUrl = (line) => {
  const m = line.match(/https:\/\/[^\s]+/);
  if (!m) return null;
  try {
    const host = new URL(m[0]).hostname;
    return /(^|\.)(claude\.ai|claude\.com|anthropic\.com)$/.test(host) ? m[0] : null;
  } catch {
    return null;
  }
};

/**
 * Start Claude Code's own sign-in. Claude Code opens the member's browser; the member approves there.
 * The app only starts the command and waits for `auth status` to turn green.
 */
export const claudeLogin = () => {
  const bin = findClaude();
  if (!bin) throw new Error("Claude Code is not installed yet.");
  const { job, existing } = startJob({ kind: "claude-login", key: "claude:login", title: "Signing in to Claude" });
  if (existing) return job.id;
  (async () => {
    const ac = new AbortController();
    job.signal.addEventListener("abort", () => ac.abort(), { once: true });
    let finished = false;
    const child = run(bin, ["auth", "login"], {
      exactEnv: claudeEnv(),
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
    job.log("Your browser opens Claude's sign-in page. Approve it there, then come back.");
    const deadline = Date.now() + 10 * 60 * 1000;
    while (Date.now() < deadline && !job.signal.aborted) {
      await new Promise((r) => setTimeout(r, 3000));
      const s = await claudeStatus({ quick: true });
      if (s.loggedIn) {
        ac.abort();
        log("claude: signed in");
        return job.finish(s);
      }
      if (finished) break;
    }
    ac.abort();
    await child;
    if (job.signal.aborted) return job.cancelled();
    const s = await claudeStatus();
    if (s.loggedIn) return job.finish(s);
    job.fail("The sign-in did not finish.", "Try again, or use “Sign in from Terminal”, which runs Claude Code's own sign-in in a window where you can paste the code it gives you.");
  })();
  return job.id;
};

/** The same sign-in, in the member's own terminal window (for when the browser hand-back needs a pasted code). */
export const claudeLoginInTerminal = () => {
  const bin = findClaude();
  if (!bin) throw new Error("Claude Code is not installed yet.");
  if (IS_WIN) {
    // a command file of its own: a line handed to "cmd /k" loses its quotes on the way and names no program
    const file = commandWindowFile(os.tmpdir(), "ras-sign-in-claude.cmd", "KovStudio - Sign in to Claude", bin, ["auth", "login"]);
    spawn(process.env.ComSpec || "cmd.exe", ["/d", "/c", "start", "", file], { detached: true, windowsHide: false, stdio: "ignore" }).unref();
  } else {
    const file = path.join(os.tmpdir(), "Sign in to Claude.command");
    fs.writeFileSync(file, `#!/bin/bash\nclear\necho "Signing in to Claude Code (for KovStudio)"\necho\n"${bin}" auth login\necho\necho "Done. You can close this window and go back to KovStudio."\n`, { mode: 0o755 });
    spawn("open", [file], { detached: true, stdio: "ignore" }).unref();
  }
  return true;
};

/** Install Claude Code with Anthropic's own installer (into the member's home folder, no admin password). */
export const installClaude = () => {
  const { job, existing } = startJob({ kind: "claude-install", key: "claude:install", title: "Installing Claude Code" });
  if (existing) return job.id;
  (async () => {
    // The installer says nothing while it downloads, so the card says how long that takes. Its last line begins
    // with a check mark: Windows PowerShell writes into a pipe in the console's old character set, where the mark
    // becomes "?" (seen on Windows, 3 December 2026: "? Installation complete!"), so PowerShell is told to write
    // UTF-8 and a mark in front of a line is taken off either way.
    job.log("Downloading Claude Code from claude.ai. This takes about a minute…");
    const say = (l) => job.log(plainLine(l));
    const r = IS_WIN
      ? await run("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", `${PS_QUIET} irm https://claude.ai/install.ps1 | iex`], { signal: job.signal, onLine: say })
      : await run("/bin/bash", ["-c", "curl -fsSL https://claude.ai/install.sh | bash"], { signal: job.signal, onLine: say });
    if (job.signal.aborted) return job.cancelled();
    // the first start of a program that was just downloaded can take a while (a virus scan reads all of it first)
    job.log("Checking that Claude Code runs…");
    const s = await claudeStatus();
    if (r.code === 0 && s.installed) return job.finish(s);
    job.fail("Claude Code could not be installed.", "Check your internet connection and try again. If an antivirus blocked it, allow it and install again.");
  })();
  return job.id;
};

// ── running Claude in a film's folder ─────────────────────────────────────────────────────────────────────────
// Commands run through Claude Code's Bash tool. On a Windows computer without Git for Windows there is no Bash
// tool: Claude Code hands the AI a PowerShell tool in its place (and may offer both when Git is there). Both are
// allowed: without that, every command on such a computer is refused and no video can be built (0.1.4 did that).
const ALLOWED_TOOLS = ["Bash", "PowerShell", "Read", "Write", "Edit", "MultiEdit", "Glob", "Grep", "WebSearch", "WebFetch", "Skill", "TodoWrite", "NotebookEdit"];
const DENIED_TOOLS = ["Bash(sudo:*)", "Bash(su:*)", "PowerShell(sudo *)", "PowerShell(runas *)", "PowerShell(Start-Process * -Verb RunAs*)"];
// Helpers (subagents) are the Agent tool, called Task in older versions. The AI works alone unless the person has
// approved helpers for this video (see chat.js): without that, the tool is taken away for the request.
const HELPER_TOOLS = ["Agent", "Task"];

const running = new Map(); // key (project id) → { child, stop(), more(text, id) }

export const isClaudeRunning = (key) => running.has(key);
export const anyClaudeRunning = () => running.size > 0;

/**
 * Hands a request that is at work one more message from the person. True when it went down the line: Claude Code
 * then reads it when its current step ends, or right after its reply, and the request's events say so
 * ({ type: "taken", id }). False when this request can take no more (its line is closed, it was stopped, there is
 * none): the caller then sends the message as a request of its own.
 */
export const tellClaude = (key, text, id) => running.get(key)?.more(text, id) ?? false;

export const stopClaude = (key) => {
  const r = running.get(key);
  if (!r) return false;
  r.stop();
  return true;
};

const friendlyFailure = (text) => {
  const t = String(text || "");
  if (/not logged in|please run \/login|login expired|authentication_failed|invalid api key/i.test(t)) return { code: "signed_out", message: "Claude is not signed in. Connect Claude, then send your message again." };
  if (/hit your (session|weekly|opus) limit|usage limit|credits_required|rate.?limit/i.test(t)) return { code: "limit", message: "Your Claude plan has reached its usage limit for now. Your work is saved. Send “continue” once the limit resets." };
  if (/credit balance is too low/i.test(t)) return { code: "credit", message: "The Claude account has no API credit left." };
  if (/autocompact is thrashing|prompt is too long|context window/i.test(t)) return { code: "full", message: "This conversation is full, and Claude could not make it smaller. Your video and its files are safe." };
  if (/ENOTFOUND|ECONNRESET|network|fetch failed|offline/i.test(t)) return { code: "network", message: "Claude could not be reached. Check your internet connection and send your message again." };
  return { code: "error", message: t.split("\n")[0].slice(0, 300) || "Claude stopped unexpectedly." };
};

/** The app's note for a request, as a file (see runClaude): one per conversation, written again for every request. */
const noteFile = (key, text) => {
  const dir = path.join(app.getPath("userData"), "notes");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${String(key).replace(/[^\w.-]+/g, "_").slice(0, 80) || "note"}.txt`);
  fs.writeFileSync(file, text);
  return file;
};

/**
 * Run one request. Events are handed to `onEvent` as they arrive:
 *   { type: "init", sessionId, model, connectors }   connectors: names loaded for this request, or null
 *   { type: "phase", phase, name }                    what Claude is doing right now: "thinking" | "writing" | "tool"
 *   { type: "thought_delta", text }                   words of Claude's thinking, when Claude Code shares them
 *   { type: "text_delta", text }                      streamed words of the reply
 *   { type: "text", text }                            a finished paragraph of the reply
 *   { type: "tool", id, name, input }                 Claude starts a step
 *   { type: "tool_result", id, text, isError }        the step's output
 *   { type: "limit", info }                           the plan's usage signal
 *   { type: "helper", state, id, text, steps, ok, summary }   a helper the AI started (id = its step's id):
 *                                                     "start", "progress" (what it is doing), "end"
 *   { type: "compact", state, before, after, ms }     Claude Code compacts the conversation: "start", then "done"
 *                                                     (tokens before and after, time taken) or "failed"
 *   { type: "taken", id }                             Claude Code has read a message that was sent while it
 *                                                     worked (tellClaude)
 *   { type: "done", ok, sessionId, text, cost, usage, turns, durationMs, failure }
 *
 * The line to Claude Code stays open while it works (--input-format stream-json), so the person can say more
 * without stopping it. Measured with Claude Code 2.1.330 on 3 December 2026: a message that arrives during a step
 * is read when that step ends and answered in the same reply; one that arrives while Claude is writing gets a
 * reply of its own right after (a second "init" and a second "result" in the same run); every message it reads
 * comes back on its output marked isReplay (--replay-user-messages); and the program ends when the line is closed.
 * With a helper at work in the background the same holds: a question sent meanwhile is answered at once, and
 * the helper's report still comes afterwards. Closing the line never cuts work short: Claude Code finishes what
 * it has taken in, helpers included, and then ends.
 * So the line is closed when a result has come, nothing sent is still unread and nothing works in the background.
 */
export const runClaude = ({ key, cwd, prompt, sessionId, appendSystem, model, effort, helpers = false, onEvent }) =>
  new Promise((resolve) => {
    const bin = findClaude();
    if (!bin) {
      const failure = { code: "missing", message: "Claude Code is not installed on this computer yet." };
      onEvent({ type: "done", ok: false, failure });
      return resolve({ ok: false, failure });
    }
    const args = ["-p", "--input-format", "stream-json", "--replay-user-messages", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--permission-mode", "acceptEdits", "--allowedTools", ...ALLOWED_TOOLS, ...(helpers ? HELPER_TOOLS : []), "--disallowedTools", ...DENIED_TOOLS, ...(helpers ? [] : HELPER_TOOLS)];
    // Windows allows about 32,000 characters on one command line, and this note with the person's rules can be
    // longer; there it goes in a file. Elsewhere it stays on the line, as every Claude Code version understands.
    if (appendSystem && IS_WIN) args.push("--append-system-prompt-file", noteFile(key, appendSystem));
    else if (appendSystem) args.push("--append-system-prompt", appendSystem);
    if (sessionId) args.push("--resume", sessionId);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    args.push(...approverArgs(key)); // anything not allowed outright (the member's connectors) is put to the app first

    let child;
    try {
      const s = startable(bin, args); // a Claude Code that came from npm is a .cmd file on Windows
      child = spawn(s.file, s.args, { cwd, env: runEnv(), windowsVerbatimArguments: !!s.verbatim, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    } catch (err) {
      const failure = friendlyFailure(err.message);
      onEvent({ type: "done", ok: false, failure });
      return resolve({ ok: false, failure });
    }
    let stopped = false;
    let result = null;
    const results = []; // a request has one result, or one more for each time a background helper reported back
    const started = Date.now();
    let session = sessionId || null;
    let compacting = false;
    let firstReceipt = false;
    const errLines = [];
    const stop = () => {
      stopped = true;
      closeLine(); // interrupted, it must not sit waiting for another message
      try {
        if (IS_WIN) spawn(TASKKILL, ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
        else {
          child.kill("SIGINT");
          setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 4000);
        }
      } catch {}
    };
    // ── the line to Claude Code ──
    const asLine = (text) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }) + "\n";
    const unread = []; // messages sent while it worked that it has not read yet, oldest first: { id, text }
    const atWorkBehind = new Set(); // helpers that work in the background (their step's id)
    const toolOf = new Map(); // step id → the tool's name
    let lineOpen = true;
    let resultIn = false; // a result has come since the last thing was read
    let lastChance = null; // a clock that runs while the request looks finished but may still read something
    let idle = null; // a clock that runs while Claude Code says nothing at all
    function closeLine() {
      clearTimeout(lastChance);
      clearTimeout(idle);
      if (!lineOpen) return;
      lineOpen = false;
      try {
        child.stdin.end();
      } catch {}
    }
    const more = (text, id) => {
      if (!lineOpen || stopped || child.exitCode !== null) return false;
      try {
        child.stdin.write(asLine(text));
      } catch {
        return false;
      }
      unread.push({ id, text });
      return true;
    };
    // When is the request over? A result is in, nothing sent is unread and nothing works in the background: the
    // line is closed at once. Something sent is still unread: a reply to it follows (measured: its receipt comes
    // about a second after the result), so the line stays open; without a receipt after 10 seconds it is closed
    // all the same. A helper still works in the background: the line stays open, so the person can go on asking,
    // and it is closed when the helper has ended (Claude Code then still writes the helper's report and ends).
    const settle = () => {
      clearTimeout(lastChance);
      if (!lineOpen || !resultIn) return;
      if (unread.length) lastChance = setTimeout(closeLine, 10000);
      else if (!atWorkBehind.size) closeLine();
    };
    // Ten minutes without a single line from Claude Code (a step that long does happen: a render): the line is
    // closed. The work goes on; only a message sent after that waits for the request to end.
    const heard = () => {
      clearTimeout(idle);
      if (lineOpen) idle = setTimeout(closeLine, 10 * 60 * 1000);
    };
    heard();
    running.set(key, { child, stop, more });

    child.stdin.on("error", () => {});
    child.stdin.write(asLine(prompt));

    const handle = (m) => {
      heard();
      if (m.session_id) session = m.session_id;
      // the start of a request also names the connectors Claude Code has for it so far, each with its state
      // ("connected", "pending", "failed", "needs-auth"); null when it does not say
      if (m.type === "system" && m.subtype === "init") return onEvent({ type: "init", sessionId: m.session_id, model: m.model, connectors: Array.isArray(m.mcp_servers) ? m.mcp_servers.map((x) => ({ name: String(x?.name || ""), status: String(x?.status || "") })) : null });
      if (m.type === "system" && m.subtype === "status") {
        if (m.status === "requesting") return onEvent({ type: "phase", phase: "thinking" }); // a request went to Claude
        // Claude Code compacts the conversation: "compacting", then an empty status with how it went, then the boundary
        if (m.status === "compacting") {
          if (!compacting) onEvent({ type: "compact", state: "start" });
          compacting = true;
        } else if (compacting && m.compact_result && m.compact_result !== "success") {
          compacting = false;
          onEvent({ type: "compact", state: "failed" });
        }
        return;
      }
      // a helper at work (Claude Code calls it a task): what it is doing now, and when it has finished
      if (m.type === "system" && m.tool_use_id && /^task_(started|progress|notification)$/.test(m.subtype || "")) {
        const u = m.usage || {};
        if (m.subtype === "task_started") {
          // Only a helper holds the line open: its report is worth waiting for with the line open, so the person
          // can ask meanwhile. A shell command left running in the background may never end; Claude Code waits
          // for it at its own exit, as it always did.
          if (m.is_backgrounded && /^(Agent|Task)$/.test(toolOf.get(m.tool_use_id) || "")) {
            atWorkBehind.add(m.tool_use_id);
            clearTimeout(lastChance);
          }
          return onEvent({ type: "helper", state: "start", id: m.tool_use_id, background: !!m.is_backgrounded });
        }
        if (m.subtype === "task_progress") return onEvent({ type: "helper", state: "progress", id: m.tool_use_id, text: String(m.description || ""), steps: u.tool_uses ?? null, ms: u.duration_ms ?? null });
        if (atWorkBehind.delete(m.tool_use_id)) settle(); // its report follows as a reply of its own
        return onEvent({ type: "helper", state: "end", id: m.tool_use_id, ok: m.status === "completed", summary: String(m.summary || ""), steps: u.tool_uses ?? null, ms: u.duration_ms ?? null });
      }
      if (m.type === "system" && m.subtype === "compact_boundary") {
        compacting = false;
        const c = m.compact_metadata || {};
        return onEvent({ type: "compact", state: "done", trigger: c.trigger || "auto", before: c.pre_tokens ?? null, after: c.post_tokens ?? null, ms: c.duration_ms ?? null });
      }
      if (m.type === "stream_event") {
        if (m.parent_tool_use_id) return; // a helper agent's own stream: the helper's step is shown instead
        const e = m.event || {};
        if (e.type === "content_block_start") {
          const b = e.content_block || {};
          if (b.type === "thinking" || b.type === "redacted_thinking") onEvent({ type: "phase", phase: "thinking" });
          else if (b.type === "text") onEvent({ type: "phase", phase: "writing" });
          else if (b.type === "tool_use" || b.type === "server_tool_use") onEvent({ type: "phase", phase: "tool", name: b.name || "" }); // Claude is writing the step's input
        } else if (e.type === "content_block_delta") {
          if (e.delta?.type === "text_delta" && e.delta.text) onEvent({ type: "text_delta", text: e.delta.text });
          else if (e.delta?.type === "thinking_delta" && e.delta.thinking) onEvent({ type: "thought_delta", text: e.delta.thinking });
        }
        return;
      }
      if (m.type === "assistant") {
        if (m.error) errLines.push(String(m.error));
        if (m.parent_tool_use_id) return;
        for (const b of m.message?.content || []) {
          if (b.type === "text" && b.text?.trim()) onEvent({ type: "text", text: b.text });
          else if (b.type === "tool_use") {
            toolOf.set(b.id, b.name);
            onEvent({ type: "tool", id: b.id, name: b.name, input: b.input || {} });
          }
        }
        return;
      }
      if (m.type === "user") {
        if (m.parent_tool_use_id) return;
        const content = m.message?.content;
        // A message Claude Code has just read, sent back as a receipt. The first receipt of a run is the request's
        // own first message. Every later one is a message sent while it worked: the one with the same words, or,
        // should Claude Code have changed the words on the way, the oldest one still unread (it reads them in
        // the order they were sent, so everything sent before the one it names has been read too).
        if (m.isReplay) {
          const plain = (t) => String(t).replace(/\r\n/g, "\n").trim();
          const said = plain(typeof content === "string" ? content : (Array.isArray(content) ? content : []).filter((c) => c.type === "text").map((c) => c.text).join(""));
          if (!firstReceipt) {
            firstReceipt = true;
            if (!unread.length || said.includes(plain(prompt))) return; // the request's own first message
          }
          let i = unread.findIndex((u) => plain(u.text) === said);
          if (i < 0) i = unread.findLastIndex((u) => said.includes(plain(u.text))); // several put into one
          if (i < 0 && unread.length) i = 0;
          if (i >= 0) {
            resultIn = false; // its reply has begun
            clearTimeout(lastChance);
            for (const u of unread.splice(0, i + 1)) onEvent({ type: "taken", id: u.id });
          }
          return;
        }
        for (const b of Array.isArray(content) ? content : []) {
          if (b.type !== "tool_result") continue;
          const text = typeof b.content === "string" ? b.content : (b.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
          onEvent({ type: "tool_result", id: b.tool_use_id, text: text || "", isError: !!b.is_error });
        }
        return;
      }
      if (m.type === "rate_limit_event") return onEvent({ type: "limit", info: m.rate_limit_info || {} });
      if (m.type === "result") {
        result = m;
        results.push(m);
        resultIn = true;
        settle();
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
      clearTimeout(lastChance);
      clearTimeout(idle);
      lineOpen = false;
      running.delete(key);
      const ok = !!result && !result.is_error && result.subtype === "success";
      const summary = {
        ok,
        stopped,
        sessionId: session,
        text: result?.result || "",
        cost: result?.total_cost_usd ?? null,
        // each result counts its own stretch of work only, so with several they are added up (and the time is the
        // whole request's, waiting for helpers included)
        usage: results.length > 1 ? Object.fromEntries(["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].map((k) => [k, results.reduce((a, r) => a + (r.usage?.[k] || 0), 0)])) : result?.usage || null,
        turns: results.length ? results.reduce((a, r) => a + (r.num_turns || 0), 0) : null,
        durationMs: results.length > 1 ? Date.now() - started : (result?.duration_ms ?? null),
        failure: null,
      };
      if (!ok && !stopped) {
        const raw = result?.result || (result?.errors || []).join("\n") || errLines.slice(-8).join("\n") || `Claude Code ended with code ${code}.`;
        summary.failure = result?.subtype === "error_max_turns" ? { code: "max_turns", message: "Claude reached its step limit for one request. Send “continue” to carry on." } : friendlyFailure(raw);
        log(`claude: run failed (${summary.failure.code})`);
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

export const openClaudePlans = () => shell.openExternal("https://claude.com/pricing");
