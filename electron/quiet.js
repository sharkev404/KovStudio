// A quiet run, for tests: the app works, and nothing of it appears on the screen or takes the keyboard.
//
// Why. On a Mac, showing a window brings its app to the front (Electron's show() activates the app), and a new
// app takes its place in the Dock and the menu bar. Every screen test and every release check starts the app, so
// each one took over the screen of whoever was working on the computer, switched Spaces when they were in a
// full-screen window, and had to be clicked away. A test has no use for any of that: it reads and drives the
// windows through the debugging connection, not through the screen.
//
// What a quiet run does, and only a run started with --ras-quiet (the test scripts in dev/ add it; a member's
// app never has it):
//   · the app is never the front app: no Dock icon, no menu bar (Mac), no taskbar button (Windows);
//   · its windows are shown without being activated, fully transparent, and let every click through to whatever
//     is underneath; they stay out of Mission Control and the window list;
//   · no window goes into the system's full-screen mode, which on a Mac takes the whole display, moves the window
//     to a Space of its own and brings the app to the front. A page that asks for full screen is refused, twice
//     over (the pages are told full screen does not exist, and a request that comes anyway is turned down); the
//     app's views that ask for it fill their window instead, as they do on a screen without full-screen mode.
//     Measured on 4 December 2026: without this the Reverse Engineer test took the display for a minute, and
//     making the window "not full-screenable" did not stop it, because a page's request overrides that;
//   · the pages keep drawing and their timers keep their pace although nobody can see them (the three switches
//     below are what a test browser runs with), and the system does not put the app to sleep;
//   · nothing is handed to another program: a link that would open the browser, or a folder that would open in
//     Finder, is only noted in the log;
//   · no window of the system appears: a file dialog answers "cancelled" (a test that wants files puts its own
//     answer in its place), an error box goes to the log, and the microphone is not asked for.
// Screenshots are taken from what the page drew, not from the screen, so they look the same as in a normal run.
import { app, BrowserWindow, dialog, powerSaveBlocker, session, shell, systemPreferences } from "electron";
import { log } from "./log.js";

// A packaged copy honours the switch only together with a data folder of its own (--user-data-dir, which only the
// release checks give): a quiet run can then never be the person's real app, with their login and projects,
// running where they cannot see it.
export const QUIET = app.commandLine.hasSwitch("ras-quiet") && (!app.isPackaged || app.commandLine.hasSwitch("user-data-dir"));

/** The option a window is made with: a quiet run never lets the system show a window by itself. */
export const shownAtOnce = () => !QUIET;

const hush = (win) => {
  try {
    win.setOpacity(0);
    win.setHasShadow(false);
    win.setIgnoreMouseEvents(true);
    win.setFullScreenable(false);
    win.excludedFromShownWindowsMenu = true;
    if (process.platform === "darwin") win.setHiddenInMissionControl(true);
    else win.setSkipTaskbar(true);
  } catch {}
};

/** Call once, before the app is ready. Does nothing in a normal run. */
export const startQuiet = () => {
  if (!QUIET) return;
  for (const s of ["disable-backgrounding-occluded-windows", "disable-renderer-backgrounding", "disable-background-timer-throttling"]) app.commandLine.appendSwitch(s);
  app.commandLine.appendSwitch("blink-settings", "fullscreenSupported=false");
  const backstage = () => process.platform === "darwin" && app.setActivationPolicy("accessory");
  backstage();
  // one replaced function at a time: one that cannot be replaced must not stop the others
  const swap = (owner, name, fn) => {
    try {
      owner[name] = fn;
    } catch {}
  };

  // every window, whoever makes it: shown without activating, never focused
  const inactive = BrowserWindow.prototype.showInactive;
  const proto = BrowserWindow.prototype;
  swap(proto, "show", function show() {
    inactive.call(this);
  });
  for (const name of ["focus", "moveTop", "setFullScreen", "setSimpleFullScreen", "restore"]) swap(proto, name, function quiet() {});
  swap(app, "focus", () => {});
  app.on("browser-window-created", (_e, win) => hush(win));

  // nothing goes to the browser or to Finder
  swap(shell, "openExternal", async (url) => log(`quiet: not opened in the browser: ${String(url).slice(0, 200)}`));
  swap(shell, "showItemInFolder", (p) => log(`quiet: not shown in the folder: ${p}`));
  swap(shell, "openPath", async (p) => (log(`quiet: not opened: ${p}`), ""));
  // and no window of the system: these are shown by the system itself, past everything above
  swap(dialog, "showOpenDialog", async () => ({ canceled: true, filePaths: [] }));
  swap(dialog, "showSaveDialog", async () => ({ canceled: true, filePath: "" }));
  swap(dialog, "showMessageBox", async () => ({ response: 0, checkboxChecked: false }));
  swap(dialog, "showErrorBox", (title, text) => log(`quiet: an error box was not shown: ${title}: ${text}`));
  swap(systemPreferences, "askForMediaAccess", async () => false);

  app.whenReady().then(() => {
    backstage(); // again: the start-up of the app itself may have set it back
    powerSaveBlocker.start("prevent-app-suspension");
    // the app's own pages ask nothing else that needs an answer; the sign-in pages have their own session, which
    // refuses everything already (it is gone)
    session.defaultSession.setPermissionRequestHandler((_wc, permission, answer) => answer(permission !== "fullscreen"));
    log("quiet: this run stays off the screen (started with --ras-quiet)");
  });
};
