# KovStudio

A private Electron app for making narrated animated videos. It drives the person's own Claude Code or their
own Codex — whichever they picked at the welcome — and is for their own computers.
It is never published, shared or redistributed.

## "Set up KovStudio for me"

Run this and report what it says. It needs nothing on the computer beforehand and takes a few minutes:

```powershell
powershell -ExecutionPolicy Bypass -File setup.ps1
```

Then check it starts, and tell the person to open it from the Desktop shortcut:

```powershell
.\KovStudio.cmd
```

Do **not** install ffmpeg, Blender, Python or uv for them. The app installs what it needs from its own Home
page, into its own folder, picking only what the styles on that computer use. Blender included: a style that
draws with it installs it (portable build, `electron/system.js` → `installers.blender`), and Settings → System
has an Install button for it.

## How this app is built

The interface in `dist/` is **built and minified** — there is no source for it in this repository and it cannot
be edited line by line. Everything this app adds to the interface lives in `dist/kov/kov.js`, a script that
runs beside it and works on the finished page, and `dist/assets/kov-theme.css`, which replaces the design
tokens. Two rules keep that layer safe next to React:

- never remove a node the interface made — hide it, so React still finds it where it left it;
- never assume a change sticks — every patch does nothing when run twice, and an observer runs them again
  after each re-render.

The main process in `electron/` **is** ordinary source and is edited directly.

`electron/kov.js` holds the settings this app keeps for itself: what the agent may do without asking (per
project and overall), where finished videos are copied, and the welcome. `electron/thumbnail.js` draws a
designed thumbnail into a canvas — a canvas, because a window can never be taller than the screen and a
Short's thumbnail is 1920 tall. `electron/remove.js` deletes a project's files the careful Windows way.

## Checking a change

The app can photograph itself, which beats clicking through it:

```powershell
node_modules\electron\dist\electron.exe . --kov-shots=.shots\light
```

Read `.shots\light\report.json` afterwards: it lists the sidebar, the settings sections, the name shown in the
sidebar, any other studio named on screen, and every error the page reported. Then
look at the PNGs. `--kov-shots-theme=dark` does the same in the dark theme.

## House rules

- The whole interface is in English.
- The projects folder (Settings -> Your projects shows where) holds the style kits and every film. The app
  reads and writes it at runtime; never change it by hand.
- Nothing that spends the person's credits runs without their yes, unless they handed that action over for a
  project in its own panel. That rule lives in `electron/connectors.js` and must stay.
