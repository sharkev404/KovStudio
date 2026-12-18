// Talking to a style's kit.
// Every kit ships one bridge script (tools/studio.mjs, see kits/STYLE-CONTRACT.md). The app never looks inside a
// kit's folders or calls its tools by name: it asks the bridge, and the bridge answers with one line
// "@studio <JSON>" plus ordinary log lines for people.
import fs from "node:fs";
import path from "node:path";
import { run, which } from "./proc.js";

const clean = (line) => String(line).replace(/\u001b\[[0-9;]*[A-Za-z]/g, "").trimEnd();

/**
 * Run one bridge command in a workspace.
 * Resolves { ok, code, data, lines, error }: `data` is the "@studio" answer (or null), `error` a plain sentence.
 * `onLine` receives every other line as it is printed. `env` adds to the tool's environment.
 */
export const callBridge = async (workspace, script, args, { signal, onLine, env } = {}) => {
  const node = which("node");
  if (!node) return { ok: false, code: -1, data: null, lines: [], error: "Node.js is missing. Open the system check on Home." };
  if (!fs.existsSync(path.join(workspace, script))) return { ok: false, code: -1, data: null, lines: [], error: "This style is not fully installed. Open Styles and press Repair." };
  let data = null;
  const lines = [];
  const r = await run(node, [script, ...args], {
    cwd: workspace,
    signal,
    env, // added on top of what every tool of the app gets
    onLine: (raw) => {
      const line = clean(raw);
      if (line.startsWith("@studio ")) {
        try {
          data = JSON.parse(line.slice(8));
        } catch {}
        return;
      }
      if (!line.trim()) return;
      lines.push(line);
      if (lines.length > 400) lines.shift();
      try {
        onLine?.(line);
      } catch {}
    },
  });
  const said = lines.filter((l) => l.startsWith("✗")).pop();
  const error = r.code === 0 ? null : said ? said.replace(/^✗\s*/, "") : lines.slice(-3).join(" ") || "The kit's tool stopped without saying why.";
  return { ok: r.code === 0, code: r.code, data, lines, error, cancelled: !!signal?.aborted };
};

/** A path the bridge gave (relative to the workspace, forward slashes) as a full path on this computer. */
export const fromWorkspace = (workspace, rel) => {
  if (!rel) return null;
  const p = path.resolve(workspace, ...String(rel).split(/[\\/]+/));
  return p === workspace || p.startsWith(workspace + path.sep) ? p : null; // never outside the workspace
};
