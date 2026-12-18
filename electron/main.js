// KovStudio: the app's entry point.
// What this file sets up, and what it deliberately does not:
//   - no membership gate: the main window opens straight away;
//   - no auto-updater: it pointed at another project's release channel and would have replaced this app;
//   - the data folder is <user folder>\.kovstudio, so this app never touches the other one's login or state;
//   - no Windows "started inside another app's container" dance: this app is run from its own folder.
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, shell } from "electron";
import os from "node:os";
import path from "node:path";
import { startApprover, stopApprover } from "./approver.js";
import { anyAgentRunning } from "./engines.js";
import { flushChats } from "./chat.js";
import { broadcast, registerIpc, setBroadcastTarget } from "./ipc.js";
import { anyRunning } from "./jobs.js";
import { log } from "./log.js";
import { APP_ROOT, IS_MAC, IS_WIN, setProjectsRoot, WINDOW_ICON } from "./paths.js";
import { closeAllPreviews, startPreviewServer } from "./preview.js";
import { startQuiet } from "./quiet.js";
import { refreshStatus, writeStatus } from "./status.js";
import { store } from "./store.js";
import { shareInstalled } from "./styles.js";

export const APP_NAME = "KovStudio";
app.setName(APP_NAME);
startQuiet(); // a test run started with --ras-quiet stays off the screen (quiet.js); a normal run is untouched

// A development run may keep its data somewhere else, so tests never touch the real data.
if (!app.isPackaged && process.env.KOV_USER_DATA) app.setPath("userData", process.env.KOV_USER_DATA);
// Windows: a visible folder of the app's own in the user's home.
else if (IS_WIN && !app.commandLine.hasSwitch("user-data-dir")) app.setPath("userData", path.join(os.homedir(), ".kovstudio"));

// A window with something else on top of it stops painting, and then a photograph of it is the screen as it was
// before the last click. The run that photographs the app asks for that saving to be left off.
if (!app.isPackaged && app.commandLine.hasSwitch("kov-shots")) {
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
}

let mainWin = null;
let quitting = false;

const themeNow = () => {
  const t = store.get("theme", "light");
  return t === "system" ? (nativeTheme.shouldUseDarkColors ? "dark" : "light") : t;
};

const createMainWindow = () => {
  if (mainWin && !mainWin.isDestroyed()) {
    mainWin.show();
    return mainWin.focus();
  }
  const saved = store.get("window", {});
  mainWin = new BrowserWindow({
    width: saved.width || 1380,
    height: saved.height || 880,
    x: saved.x,
    y: saved.y,
    minWidth: 1080,
    minHeight: 700,
    show: false,
    title: APP_NAME,
    icon: WINDOW_ICON,
    titleBarStyle: IS_MAC ? "hiddenInset" : "default",
    trafficLightPosition: IS_MAC ? { x: 18, y: 18 } : undefined,
    backgroundColor: themeNow() === "dark" ? "#0b0b0c" : "#fbfbfc",
    webPreferences: { preload: path.join(APP_ROOT, "electron", "preload.cjs"), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  mainWin.once("ready-to-show", () => {
    mainWin?.show();
    writeStatus("main");
  });
  const wc = mainWin.webContents;
  // a window that was shown before its first picture never says "ready to show": the page having loaded counts too
  wc.once("did-finish-load", () => {
    writeStatus("main");
    // a development run can photograph every screen and then close itself (shots.js)
    if (!app.isPackaged && app.commandLine.hasSwitch("kov-shots")) {
      import("./shots.js")
        .then(({ runShots }) => runShots(mainWin, app.commandLine.getSwitchValue("kov-shots"), app.commandLine.getSwitchValue("kov-shots-theme")))
        .catch((err) => log("shots failed:", String(err?.stack || err).slice(0, 800)))
        .finally(() => setTimeout(() => app.quit(), 500));
    }
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (e) => e.preventDefault()); // the interface is one page; links open in the browser
  mainWin.on("close", () => {
    if (!mainWin.isDestroyed() && !mainWin.isMinimized() && !mainWin.isFullScreen()) store.set("window", mainWin.getBounds());
  });
  mainWin.on("closed", () => {
    mainWin = null;
    if (!quitting) app.quit();
  });
  if (!app.isPackaged && process.env.KOV_DEV_URL) mainWin.loadURL(process.env.KOV_DEV_URL);
  else mainWin.loadFile(path.join(APP_ROOT, "dist", "index.html"));
};

const buildMenu = () => {
  const dev = !app.isPackaged;
  const template = [
    ...(IS_MAC ? [{ role: "appMenu" }] : []),
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        // Back and Forward through the pages the person has been on (the interface keeps the trail).
        { id: "nav-back", label: "Back", accelerator: "CmdOrCtrl+[", registerAccelerator: IS_MAC, click: () => broadcast("nav", "back") },
        { id: "nav-forward", label: "Forward", accelerator: "CmdOrCtrl+]", registerAccelerator: IS_MAC, click: () => broadcast("nav", "forward") },
        { type: "separator" },
        { role: "togglefullscreen" }, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, ...(dev ? [{ type: "separator" }, { role: "reload" }, { role: "toggleDevTools" }] : []),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [{ label: "Show the log file", click: () => shell.showItemInFolder(path.join(app.getPath("userData"), "logs", "main.log")) }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

// Whatever goes wrong unexpectedly is written into the log.
process.on("uncaughtException", (err) => log("crash: an error nobody caught:", String(err?.stack || err).slice(0, 1500)));
process.on("unhandledRejection", (err) => log("crash: a failure nobody handled:", String(err?.stack || err).slice(0, 1500)));
app.on("render-process-gone", (_e, _wc, d) => log(`crash: a window's page went away (${d.reason}, code ${d.exitCode})`));
app.on("child-process-gone", (_e, d) => log(`crash: a helper process went away (${d.type}, ${d.reason}, code ${d.exitCode})`));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    refreshStatus();
    if (mainWin && !mainWin.isDestroyed()) {
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
    }
  });

  app.whenReady().then(async () => {
    log(`start ${app.getVersion()} on ${process.platform} ${process.arch}`);
    if (app.commandLine.hasSwitch("kov-nickname")) {
      store.set("nickname", String(app.commandLine.getSwitchValue("kov-nickname") || "").replace(/\s+/g, " ").trim().slice(0, 40));
      log("settings: the name shown in the app was set as the app started");
    }
    writeStatus("starting");
    // The folder the films live in, if it was moved in Settings. This runs before anything reads a path, because
    // every style's workspace is worked out from it: applying it later would leave half the app looking elsewhere.
    const movedTo = String(store.get("projectsRoot", "") || "");
    if (movedTo) {
      setProjectsRoot(movedTo);
      log(`projects folder: ${movedTo} (set in Settings)`);
    }
    nativeTheme.themeSource = store.get("theme", "light");
    if (IS_MAC && !app.isPackaged) app.dock?.setIcon(nativeImage.createFromPath(path.join(APP_ROOT, "assets", "icon.png")));
    buildMenu();
    registerIpc();
    setBroadcastTarget(() => mainWin);
    await startPreviewServer().catch((err) => log("preview server failed to start", String(err.message || err)));
    await startApprover().catch((err) => log("approver failed to start", String(err.message || err)));
    // styles installed before the engine was shared: store their identical files once (quiet, and quick when done)
    setTimeout(() => !anyRunning() && shareInstalled(), 12000);
    createMainWindow();
  });

  app.on("activate", () => {
    if (!mainWin || mainWin.isDestroyed()) createMainWindow();
    else mainWin.show();
  });

  app.on("before-quit", () => {
    quitting = true;
    writeStatus("closed");
    closeAllPreviews();
    stopApprover();
    flushChats();
    store.flush();
  });

  app.on("window-all-closed", () => app.quit());
}
