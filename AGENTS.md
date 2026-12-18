# KovStudio — for the agent setting this up

Codex reads this file; Claude Code reads `CLAUDE.md`. They say the same thing, and `CLAUDE.md` says more about
how the app is built. Read that one too before changing anything in here.

## "Set up KovStudio for me"

One command. It needs nothing on the computer beforehand and takes a few minutes:

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

It finds Node.js or fetches its own copy into `.runtime\node`, installs Electron, checks the Electron program
really unpacked, and writes `KovStudio.cmd` plus a Desktop shortcut. Report what it printed.

Then check it starts, and tell the person to open it from the Desktop shortcut:

```powershell
.\KovStudio.cmd
```

The app opens on a welcome that asks their name, **which agent makes their videos — Claude or Codex** — what it
may do without asking, and where finished videos go. After that, Home lists what that computer still needs with
a button for each.

## Do not install the video tools yourself

Not ffmpeg, not Blender, not Python, not uv. The app installs what it needs from its own Home page, into its
own folder, picking only what the styles on that computer use — no administrator password, nothing
system-wide. Blender included: a style that draws with it installs a portable build
(`electron/system.js` → `installers.blender`), and Settings → System has an Install button for it.

If a tool is already on the computer the app uses it; it never replaces one.

## What is where

| | |
|---|---|
| `electron/` | the app itself: windows, jobs, the chat with the agent, the kits' bridge |
| `dist/` | the interface, built and minified; `dist/kov/` is the layer that works on top of it |
| `styles/` | the style kits, installed from inside the app |
| `setup.ps1` | this install |

## House rules

- The whole interface is in English.
- The projects folder (Settings → Your projects shows where) holds the style kits and every film. The app
  reads and writes it at runtime; never change it by hand.
- Nothing that spends the person's credits runs without their yes, unless they handed that action over for a
  project in its own panel. That rule lives in `electron/connectors.js` and must stay.
