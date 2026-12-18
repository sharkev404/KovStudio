// The approver: a tiny local server that Claude Code asks before it uses anything the app has not allowed outright.
// Claude Code calls it through its own "permission prompt tool" option, as an MCP tool named `approve`. Each
// request names the tool Claude wants to use and what it wants to send; the answer is allow or deny, at once.
// The rules themselves live in connectors.js. This file is only the plumbing, and has no Electron in it.
import { randomBytes } from "node:crypto";
import http from "node:http";

const TOKEN = randomBytes(12).toString("hex");
let server = null;
let port = 0;
let decide = async () => ({ behavior: "deny", message: "Not allowed." });

/** `fn(runKey, { tool_name, input, tool_use_id })` resolves { behavior: "allow" } or { behavior: "deny", message }. */
export const setDecider = (fn) => {
  decide = fn;
};

const TOOL = {
  name: "approve",
  description: "Asks KovStudio whether Claude may use a tool. Called by Claude Code itself, not by Claude.",
  inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name"] },
};

const answerOne = async (msg, runKey) => {
  const reply = (result) => ({ jsonrpc: "2.0", id: msg.id, result });
  if (msg.id === undefined || msg.id === null) return null; // a notification: nothing to answer
  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: msg.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "kovstudio", version: "1" } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: [TOOL] });
    case "tools/call": {
      if (msg.params?.name !== TOOL.name) return { jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool" } };
      const a = msg.params.arguments || {};
      let d;
      try {
        d = await decide(runKey, { tool_name: String(a.tool_name || ""), input: a.input && typeof a.input === "object" ? a.input : {}, tool_use_id: a.tool_use_id || null });
      } catch (err) {
        d = { behavior: "deny", message: `The app could not decide (${err.message || err}).` };
      }
      const out = d.behavior === "allow" ? { behavior: "allow", updatedInput: d.updatedInput || a.input || {} } : { behavior: "deny", message: d.message || "Not allowed." };
      return reply({ content: [{ type: "text", text: JSON.stringify(out) }] });
    }
    default:
      return { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } };
  }
};

const handle = (req, res) => {
  const parts = (req.url || "").split("?")[0].split("/").filter(Boolean);
  if (parts[0] !== TOKEN || parts[1] !== "mcp") {
    res.writeHead(403);
    return res.end();
  }
  const runKey = decodeURIComponent(parts[2] || "");
  if (req.method === "DELETE") {
    res.writeHead(200);
    return res.end();
  }
  if (req.method !== "POST") {
    res.writeHead(405, { allow: "POST, DELETE" });
    return res.end();
  }
  let body = "";
  req.on("data", (c) => {
    body += c;
    if (body.length > 8e6) req.destroy();
  });
  req.on("end", async () => {
    let msg;
    try {
      msg = JSON.parse(body);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      return res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    }
    const many = Array.isArray(msg);
    const answers = (await Promise.all((many ? msg : [msg]).map((m) => answerOne(m, runKey)))).filter(Boolean);
    if (!answers.length) {
      res.writeHead(202);
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(many ? answers : answers[0]));
  });
};

export const startApprover = () =>
  server
    ? Promise.resolve(port)
    : new Promise((resolve, reject) => {
        const s = http.createServer(handle);
        s.on("error", reject);
        s.listen(0, "127.0.0.1", () => {
          server = s;
          port = s.address().port;
          resolve(port);
        });
      });

export const stopApprover = () => {
  server?.close();
  server = null;
};

/** The extra Claude Code options that route its permission questions for one run to this server. */
export const approverArgs = (runKey) => {
  if (!server) return [];
  const config = { mcpServers: { studio: { type: "http", url: `http://127.0.0.1:${port}/${TOKEN}/mcp/${encodeURIComponent(runKey)}` } } };
  return ["--mcp-config", JSON.stringify(config), "--permission-prompt-tool", "mcp__studio__approve"];
};
