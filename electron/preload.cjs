// The only bridge between the interface and the app. The interface can call the named channels below and
// listen to five kinds of updates. It has no direct access to files, the shell or Node.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

const CALLS = new Set([
  "app:info", "app:setTheme", "app:openExternal", "app:community", "app:reveal", "app:openPath", "app:pickFiles", "app:describeFiles", "app:savePasted", "app:micAccess", "app:saveRecording",
  "projects:setAi", "preview:timeline", "preview:snapshot",
  "settings:get", "settings:set",
  "home:state",
  "system:check", "system:install", "system:report",
  "signin:status", "signin:signOut", "signin:setPresence",
  "claude:status", "claude:login", "claude:loginTerminal", "claude:install", "usage:summary",
  "codex:status", "codex:login", "codex:loginTerminal", "codex:install",
  "transcription:status", "transcription:setup",
  "styles:list", "styles:install", "styles:check", "styles:pin", "styles:removal", "styles:remove",
  "projects:list", "projects:create", "projects:details", "projects:rename", "projects:remove", "projects:importable", "projects:import",
  "renders:list", "renders:poster",
  "chat:history", "chat:send", "chat:sendNow", "chat:stop", "chat:clear", "chat:approve", "chat:decline",
  "chat:keepRule", "chat:dismissRule", "chat:helpers",
  "connectors:list", "connectors:set",
  "memory:list", "memory:add", "memory:update", "memory:remove",
  "preview:open", "preview:close", "export:start",
  "jobs:list", "jobs:cancel",
  "update:state", "update:check", "update:start", "update:dismiss", "update:seen",
  "lab:state", "lab:list", "lab:create", "lab:addVideos", "lab:details", "lab:file", "lab:remove", "lab:gate", "lab:first", "lab:voice", "lab:install", "lab:pickVideos",
  // KovStudio's own
  "kov:get", "kov:set", "kov:current", "kov:project", "kov:setProject", "kov:pickFolder", "kov:thumbnail", "kov:newInSeries", "kov:folder", "kov:setFolder",
]);
const EVENTS = new Set(["job", "chat", "preview", "signin", "state", "update", "nav"]);

contextBridge.exposeInMainWorld("studio", {
  async call(channel, ...args) {
    if (!CALLS.has(channel)) throw new Error(`Unknown request: ${channel}`);
    const r = await ipcRenderer.invoke(channel, ...args);
    if (!r || !r.ok) throw new Error((r && r.error) || "Something went wrong.");
    return r.value;
  },
  on(channel, cb) {
    if (!EVENTS.has(channel)) throw new Error(`Unknown update: ${channel}`);
    const fn = (_e, payload) => cb(payload);
    ipcRenderer.on(channel, fn);
    return () => ipcRenderer.removeListener(channel, fn);
  },
  /** The real path of a file the member dropped onto the window. */
  pathOf(file) {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  platform: process.platform,
});
