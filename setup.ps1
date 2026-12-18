# KovStudio — setup for a Windows computer.
#
#   powershell -ExecutionPolicy Bypass -File setup.ps1
#
# It needs nothing on the computer beforehand. In order it will:
#   1. find Node.js, or fetch a copy of its own into .runtime\node;
#   2. install what the app is built on (Electron);
#   3. make sure the Electron program is really there — its own installer fails quietly often enough to check;
#   4. write KovStudio.cmd, which starts the app, and a shortcut on the Desktop.
#
# Everything it fetches lands inside this folder. Nothing is installed for the whole computer, no administrator
# rights are asked for, and nothing outside this folder is changed except the one Desktop shortcut.
#
# The tools for making videos — ffmpeg, uv, Blender — are not installed here. The app installs those itself
# from its Home page, so each computer gets only what the styles you use on it actually need.

$ErrorActionPreference = "Stop"
$root = $PSScriptRoot
Set-Location $root

function Say($text) { Write-Host "  $text" }
function Step($text) { Write-Host "`n$text" -ForegroundColor Cyan }
function Good($text) { Write-Host "  $text" -ForegroundColor Green }
function Bad($text) { Write-Host "  $text" -ForegroundColor Red }

Write-Host "`nKovStudio setup" -ForegroundColor White
Say "in $root"

# ── 1. Node.js ────────────────────────────────────────────────────────────────────────────────────────────
Step "1. Node.js"

$nodeDir = $null
$candidates = @()
# this folder's own copy, from a previous run
$candidates += (Join-Path $root ".runtime\node")
# the copy the app keeps in its own data folder, from an install on this computer
$candidates += (Join-Path $env:USERPROFILE ".kovstudio\runtime\node")

foreach ($c in $candidates) {
  if (Test-Path (Join-Path $c "node.exe")) { $nodeDir = $c; break }
}

if (-not $nodeDir) {
  $onPath = Get-Command node -ErrorAction SilentlyContinue
  if ($onPath) { $nodeDir = Split-Path $onPath.Source -Parent }
}

if (-not $nodeDir) {
  Say "Node.js is not on this computer. Fetching a copy for this folder…"
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
  $index = Invoke-RestMethod -Uri "https://nodejs.org/dist/index.json" -UseBasicParsing
  $rel = ($index | Where-Object { $_.lts } | Select-Object -First 1)
  if (-not $rel) { $rel = $index[0] }
  $name = "node-$($rel.version)-win-$arch"
  $zip = Join-Path $env:TEMP "$name.zip"
  Say "Node.js $($rel.version), about 30 MB"
  Invoke-WebRequest -Uri "https://nodejs.org/dist/$($rel.version)/$name.zip" -OutFile $zip -UseBasicParsing
  $unpack = Join-Path $root ".runtime"
  New-Item -ItemType Directory -Force -Path $unpack | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $unpack -Force
  Remove-Item $zip -Force
  $nodeDir = Join-Path $root ".runtime\node"
  if (Test-Path $nodeDir) { Remove-Item $nodeDir -Recurse -Force }
  Move-Item (Join-Path $unpack $name) $nodeDir
}

$env:Path = "$nodeDir;$env:Path"
$nodeVersion = & node --version
Good "Node.js $nodeVersion  ($nodeDir)"

# ── 2. what the app is built on ───────────────────────────────────────────────────────────────────────────
Step "2. Installing what the app is built on"
Say "This is Electron, about 100 MB. It takes a minute or two the first time."

# A native program writing to its error stream is not a failure, so PowerShell is told to stop reacting to it
# while npm runs. Only npm's own exit code decides.
$before = $ErrorActionPreference
$ErrorActionPreference = "Continue"
& npm install --no-audit --no-fund
$code = $LASTEXITCODE
$ErrorActionPreference = $before
if ($code -ne 0) { Bad "npm could not finish. The lines above say why."; exit 1 }
# npm may hold back Electron's own installer, which is why the next step checks instead of trusting it.

# ── 3. is the Electron program actually there? ────────────────────────────────────────────────────────────
Step "3. Checking the Electron program"

$exe = Join-Path $root "node_modules\electron\dist\electron.exe"
if (-not (Test-Path $exe)) {
  Say "Its own installer did not unpack it. Doing that here."
  $version = (Get-Content (Join-Path $root "node_modules\electron\package.json") -Raw | ConvertFrom-Json).version
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
  $file = "electron-v$version-win32-$arch.zip"

  # the download may already be in the cache from the step above
  $cache = Join-Path $env:LOCALAPPDATA "electron\Cache"
  $zip = $null
  if (Test-Path $cache) {
    $found = Get-ChildItem $cache -Recurse -Filter $file -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found) { $zip = $found.FullName; Say "Found it in the download cache." }
  }
  if (-not $zip) {
    $zip = Join-Path $env:TEMP $file
    Say "Fetching $file…"
    Invoke-WebRequest -Uri "https://github.com/electron/electron/releases/download/v$version/$file" -OutFile $zip -UseBasicParsing
  }

  $dest = Join-Path $root "node_modules\electron\dist"
  New-Item -ItemType Directory -Force -Path $dest | Out-Null
  Expand-Archive -LiteralPath $zip -DestinationPath $dest -Force
  Set-Content -LiteralPath (Join-Path $root "node_modules\electron\path.txt") -Value "electron.exe" -Encoding ascii -NoNewline
}

if (-not (Test-Path $exe)) { Bad "The Electron program is still not there. Setup cannot finish."; exit 1 }
$size = [math]::Round((Get-ChildItem (Split-Path $exe -Parent) -Recurse -File | Measure-Object Length -Sum).Sum / 1MB)
Good "Electron is ready ($size MB)"

# ── 4. how you start it ───────────────────────────────────────────────────────────────────────────────────
Step "4. How you start it"

$cmd = Join-Path $root "KovStudio.cmd"
@"
@echo off
rem Starts KovStudio. Made by setup.ps1; delete it and run setup again to get it back.
cd /d "%~dp0"
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
"@ | Set-Content -LiteralPath $cmd -Encoding ascii
Good "KovStudio.cmd"

try {
  $link = Join-Path ([Environment]::GetFolderPath("Desktop")) "KovStudio.lnk"
  $shell = New-Object -ComObject WScript.Shell
  $s = $shell.CreateShortcut($link)
  $s.TargetPath = Join-Path $root "node_modules\electron\dist\electron.exe"
  $s.Arguments = "`"$root`""
  $s.WorkingDirectory = $root
  $s.IconLocation = Join-Path $root "assets\icon.ico"
  $s.Description = "KovStudio"
  $s.Save()
  Good "A shortcut on your Desktop"
} catch {
  Say "No Desktop shortcut this time ($($_.Exception.Message)). KovStudio.cmd starts it just as well."
}

# ── done ──────────────────────────────────────────────────────────────────────────────────────────────────
Write-Host "`nKovStudio is installed." -ForegroundColor Green
Write-Host @"

  Open it from the Desktop shortcut, or run KovStudio.cmd.

  The first time it opens it asks your name and a few questions, then Home lists
  what this computer still needs — ffmpeg, Python, a style — with a button for each.
  Blender (only the Blender-based 3D styles need it) is fetched the same way, by the style that asks for it.

"@
