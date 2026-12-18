// The AI engine that does the work: the member's own Claude Code, or their own Codex.
// One is chosen in Settings and used for every chat. Both speak to the chat in the same events (see claude.js),
// so nothing else in the app needs to know which one answered.
import { anyClaudeRunning, isClaudeRunning, runClaude, stopClaude, tellClaude } from "./claude.js";
import { anyCodexRunning, isCodexRunning, runCodex, stopCodex } from "./codex.js";
import { store } from "./store.js";

export const ENGINES = {
  claude: { id: "claude", name: "Claude", product: "Claude Code", plan: "Claude plan" },
  codex: { id: "codex", name: "Codex", product: "Codex", plan: "ChatGPT plan" },
};
export const engineId = () => (store.get("engine", "claude") === "codex" ? "codex" : "claude");
export const engineInfo = (id = engineId()) => ENGINES[id] || ENGINES.claude;
export const setEngine = (id) => {
  store.set("engine", id === "codex" ? "codex" : "claude");
  return engineId();
};

// A request is "in hand" from the moment the chat takes it on to its last line, which is a little longer than
// the engine's program is up: before it starts and after it ends the app reads the film's state, and one request
// can lead straight into the next (a message sent while the AI worked). Everything that must not happen under
// the AI's hands (a kit update, an app update, a second request) asks isAgentRunning, so it covers those gaps too.
const inHand = new Set();
export const takeOn = (key) => inHand.add(key);
export const letGo = (key) => inHand.delete(key);

export const runAgent = (engine, opts) => (engine === "codex" ? runCodex(opts) : runClaude(opts));
export const isAgentRunning = (key) => inHand.has(key) || isClaudeRunning(key) || isCodexRunning(key);
export const anyAgentRunning = () => inHand.size > 0 || anyClaudeRunning() || anyCodexRunning();
export const stopAgent = (key) => stopClaude(key) || stopCodex(key);
/**
 * One more message for a request that is at work. True when the engine took it down its open line (Claude Code
 * reads it at its next step: see claude.js); false when it cannot (Codex reads its request once, and a line that
 * is already closed takes nothing): the chat then sends it when the request has ended.
 */
export const tellAgent = (key, text, id) => tellClaude(key, text, id);
