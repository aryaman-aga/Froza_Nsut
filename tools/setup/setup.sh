#!/bin/bash
# One-time setup of Tarnwald's tools on macOS (Apple Silicon) or Linux (x86_64).
#
#   tools/setup/setup.sh           install what is missing, then run the checks
#   tools/setup/setup.sh --check   only run the checks (installs and changes nothing)
#
# Every step is skipped when it is already done, so running it again is safe and quick:
#   1. Python 3.13 (bpy 5.3.1 needs exactly 3.13): python3.13 on PATH, Homebrew's, the python.org build or
#      `uv python find 3.13` (TARNWALD_PYTHON=/path/to/python3.13 picks one). It makes .venv with it, unless
#      .venv already runs Python 3.13.
#   2. pip install -r requirements.txt into .venv (skipped when every pinned version is installed).
#   3. npm ci (skipped when node_modules matches package-lock.json).
#   4. npx playwright install chromium, unless PLAYWRIGHT_BROWSERS_PATH names an existing directory.
#   5. The checks: git; node -v (22.12 or later); node_modules; .venv/bin/python -c "import bpy, numpy, numba,
#      scipy"; the pinned versions; a tiny bpy run (a cube exported to GLB in a temporary directory, and the
#      Cycles render device); headless Chromium with WebGL 2 (tools/test/chromium.mjs).
# It doesn't install git, Node or Python: when one is missing it says how to install it.
#
# Nothing outside the repository changes except Playwright's browser cache (~/Library/Caches/ms-playwright on
# macOS, ~/.cache/ms-playwright on Linux): pip runs without its cache, npm and uv get a temporary one, and
# temporary files are removed on exit. Written for macOS's bash 3.2 in plain POSIX sh (no arrays, no bash 4
# features), so `sh tools/setup/setup.sh` works too.

usage() { printf 'usage: tools/setup/setup.sh [--check]\n' >&2; }

MODE=install
case "${1:-}" in
  '') ;;
  --check) MODE=check ;;
  -h|--help) awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "$0"; exit 0 ;;
  *) usage; exit 2 ;;
esac
if [ $# -gt 1 ]; then usage; exit 2; fi

cd "$(dirname "$0")/../.." || exit 2
if [ ! -f package-lock.json ] || [ ! -f requirements.txt ]; then
  printf 'setup: %s is not the Tarnwald repository\n' "$(pwd)" >&2
  exit 2
fi

TMPD=$(mktemp -d "${TMPDIR:-/tmp}/tarnwald-setup.XXXXXX") || { printf 'setup: no temporary directory\n' >&2; exit 1; }
cleanup() { rm -rf "$TMPD"; }
trap cleanup EXIT
trap 'cleanup; trap - EXIT; exit 130' INT
trap 'cleanup; trap - EXIT; exit 143' TERM

# npm's cache, logs, update check and compile cache (Node puts that in the system temp folder), and uv's
# interpreter cache, go to the temporary directory.
npm_config_cache=$TMPD/npm-cache
npm_config_update_notifier=false
NODE_COMPILE_CACHE=$TMPD/node-compile-cache
UV_NO_CACHE=1
export npm_config_cache npm_config_update_notifier NODE_COMPILE_CACHE UV_NO_CACHE

FAILS=0
ok()   { printf '  ok    %s\n' "$1"; }
note() { printf '  -     %s\n' "$1"; }
fail() {
  FAILS=$((FAILS + 1))
  printf '  FAIL  %s\n' "$1"
  shift
  for line in "$@"; do printf '        %s\n' "$line"; done
}
show_tail() { tail -n "$2" "$1" | sed 's/^/        /'; }  # FILE LINES

# ---------------------------------------------------------------------------------------------------------------
# Platform. bpy 5.3.1 has Python 3.13 wheels for macOS 13+ on Apple Silicon and Linux x86_64 (and Windows); numba
# 0.68.1 and llvmlite 0.50.0 have none for Intel Macs either.
# ---------------------------------------------------------------------------------------------------------------
OS=$(uname -s)
ARCH=$(uname -m)
PY_PLATFORM_OK=1
PY_PLATFORM_WHY=
case "$OS" in
  Darwin)
    MACOS=$(sw_vers -productVersion 2>/dev/null)
    PLATFORM="macOS ${MACOS:-?} on $ARCH"
    if [ "$ARCH" != arm64 ]; then
      PY_PLATFORM_OK=0
      if [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ]; then
        PY_PLATFORM_WHY="this terminal runs under Rosetta (x86_64): open a native arm64 terminal and run the setup again"
      else
        PY_PLATFORM_WHY="Intel Macs can't install bpy 5.3.1, numba 0.68.1 and llvmlite 0.50.0 for Python 3.13 (no wheels): the Blender and world tools need an Apple Silicon Mac. The game and the Node tools work."
      fi
    elif [ "${MACOS%%.*}" -lt 13 ] 2>/dev/null; then
      PY_PLATFORM_OK=0
      PY_PLATFORM_WHY="bpy 5.3.1 needs macOS 13 or later"
    fi
    ;;
  Linux)
    PLATFORM="Linux on $ARCH"
    if [ "$ARCH" != x86_64 ]; then
      PY_PLATFORM_OK=0
      PY_PLATFORM_WHY="bpy 5.3.1 has Linux wheels for x86_64 only"
    fi
    ;;
  *)
    PLATFORM="$OS on $ARCH"
    PY_PLATFORM_OK=0
    PY_PLATFORM_WHY="this script supports macOS and Linux"
    ;;
esac

# ---------------------------------------------------------------------------------------------------------------
# git and Node
# ---------------------------------------------------------------------------------------------------------------
check_git() {
  GIT=$(command -v git 2>/dev/null)
  if [ -z "$GIT" ]; then
    if [ "$OS" = Darwin ]; then
      fail "git: not found" "Install the Xcode Command Line Tools (xcode-select --install), or: brew install git"
    else
      fail "git: not found" "Install it with your package manager, e.g. sudo apt install git"
    fi
    return 1
  fi
  # macOS's /usr/bin/git is a stub that opens an installer dialog when the Command Line Tools are missing.
  if [ "$OS" = Darwin ] && [ "$GIT" = /usr/bin/git ] && ! xcode-select -p >/dev/null 2>&1; then
    fail "git: needs the Xcode Command Line Tools" "Install them with: xcode-select --install"
    return 1
  fi
  if GIT_V=$(git --version 2>/dev/null); then
    ok "$GIT_V"
  else
    fail "git: '$GIT --version' failed"
    return 1
  fi
}

# node_state: NODE_STATE becomes ok, old, unknown or missing; NODE_V the output of node -v.
node_state() {
  NODE_V=
  if ! command -v node >/dev/null 2>&1; then NODE_STATE=missing; return 1; fi
  NODE_V=$(node -v 2>/dev/null)
  nv=${NODE_V#v}
  nv_major=${nv%%.*}
  nv_rest=${nv#*.}
  nv_minor=${nv_rest%%.*}
  case "$nv_major.$nv_minor" in
    *[!0-9.]* | .* | *.) NODE_STATE=unknown; return 1 ;;
  esac
  if [ "$nv_major" -gt 22 ] || { [ "$nv_major" -eq 22 ] && [ "$nv_minor" -ge 12 ]; }; then
    NODE_STATE=ok
    return 0
  fi
  NODE_STATE=old
  return 1
}

node_hints() {
  if [ "$OS" = Darwin ]; then
    for prefix in ${HOMEBREW_PREFIX:-} /opt/homebrew /usr/local; do
      if [ -x "$prefix/opt/node@22/bin/node" ]; then
        printf '        %s\n' "Homebrew's node@22 is installed but isn't first on PATH. Add this line to ~/.zshrc and open a new terminal:" \
          "  export PATH=\"$prefix/opt/node@22/bin:\$PATH\""
        return 0
      fi
    done
    printf '        %s\n' "Install Node 22 (22.12 or later), then run the setup again:" \
      "  brew install node@22, then add its bin directory to PATH as brew explains (node@22 is keg-only)" \
      "  or the macOS installer of Node 22 LTS from https://nodejs.org"
  else
    printf '        %s\n' "Install Node 22.12 or later (https://nodejs.org, nvm, or your distribution's nodejs 22), then run the setup again."
  fi
}

check_node() {
  node_state
  case "$NODE_STATE" in
    ok) ok "node $NODE_V"; return 0 ;;
    missing) fail "node: not found (Tarnwald needs Node 22.12 or later)"; node_hints ;;
    old) fail "node $NODE_V is too old: Tarnwald needs 22.12 or later"; node_hints ;;
    *) fail "node: can't read the version from 'node -v' ($NODE_V)" ;;
  esac
  return 1
}

# node_modules_ok: true if every package in package-lock.json that this machine needs is installed at its locked
# version (and the lock matches package.json); the result or the differences go to $TMPD/node_modules.txt.
node_modules_ok() {
  node - > "$TMPD/node_modules.txt" 2>&1 <<'EOF'
const fs = require('fs');
const path = require('path');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const pkg = read('package.json');
const lock = read('package-lock.json');
const problems = [];
const root = lock.packages?.[''] ?? {};
for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
  for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
    if (root[field]?.[name] !== spec) problems.push(`package-lock.json doesn't match package.json for ${name} (npm install updates it)`);
  }
}
// npm skips optional packages for other systems (e.g. fsevents on Linux, the Linux binaries on macOS).
const libc = process.platform !== 'linux' ? null : process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl';
const allows = (list, value) => !Array.isArray(list) || !list.length || value == null
  || (!list.includes(`!${value}`) && (list.includes(value) || list.every((v) => v.startsWith('!'))));
const needed = (e) => allows(e.os, process.platform) && allows(e.cpu, process.arch) && allows(e.libc, libc);
let count = 0;
for (const [key, entry] of Object.entries(lock.packages ?? {})) {
  if (!key.startsWith('node_modules/') || entry.link) continue;
  let have = null;
  try { have = read(path.join(key, 'package.json')).version; } catch {}
  if (have === entry.version) { count++; continue; }
  // A missing optional package with no platform of its own only serves another optional package npm skipped
  // (sharp's wasm32 build pulls in @emnapi/runtime and tslib), so it isn't needed either.
  if (have === null && (entry.optional || entry.devOptional) && (!needed(entry) || !(entry.os || entry.cpu || entry.libc))) continue;
  problems.push(`${key.slice('node_modules/'.length)}: ${have ?? 'not installed'}, package-lock.json has ${entry.version}`);
}
const more = problems.length > 6 ? [`... and ${problems.length - 6} more`] : [];
console.log(problems.length ? [...problems.slice(0, 6), ...more].join('\n') : `${count} packages match package-lock.json`);
process.exit(problems.length ? 1 : 0);
EOF
}

check_node_modules() {
  if node_modules_ok; then
    ok "node_modules: $(tail -n 1 "$TMPD/node_modules.txt")"
  else
    fail "node_modules doesn't match package-lock.json (tools/setup/setup.sh runs npm ci):"
    show_tail "$TMPD/node_modules.txt" 7
    return 1
  fi
}

check_browser() {
  if node tools/test/chromium.mjs > "$TMPD/chromium.txt" 2>&1; then
    ok "headless Chromium: $(tail -n 1 "$TMPD/chromium.txt")"
  else
    fail "headless Chromium (node tools/test/chromium.mjs):"
    show_tail "$TMPD/chromium.txt" 4
    printf '        %s\n' "tools/setup/setup.sh installs Playwright's Chromium (npx playwright install chromium)." \
      "If only the GPU is missing, TARNWALD_GL=software runs the browser checks on software WebGL meanwhile."
    return 1
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Python 3.13 and .venv
# ---------------------------------------------------------------------------------------------------------------

# py_ok PYTHON: true if PYTHON runs and is Python 3.13 built for this machine (arm64 on macOS); sets PY_VERSION.
# PROBE keeps what it reported ("<major.minor> <machine> <version>").
py_ok() {
  PROBE=$("$1" -c 'import platform, sys; print("%d.%d %s %s" % (sys.version_info[0], sys.version_info[1], platform.machine(), platform.python_version()))' 2>/dev/null) || return 1
  set -- "$1" $PROBE
  [ "$2" = 3.13 ] || return 1
  if [ "$OS" = Darwin ] && [ "$3" != arm64 ]; then return 1; fi
  PY_VERSION=$4
  return 0
}

# find_python: PY becomes the first Python 3.13 for this machine, in the order the header lists.
find_python() {
  PY=
  if [ -n "${TARNWALD_PYTHON:-}" ]; then
    if py_ok "$TARNWALD_PYTHON"; then PY=$TARNWALD_PYTHON; return 0; fi
    return 1
  fi
  for cand in python3.13 ${HOMEBREW_PREFIX:+$HOMEBREW_PREFIX/bin/python3.13} \
      /opt/homebrew/bin/python3.13 /opt/homebrew/opt/python@3.13/bin/python3.13 \
      /usr/local/bin/python3.13 /usr/local/opt/python@3.13/bin/python3.13 \
      /Library/Frameworks/Python.framework/Versions/3.13/bin/python3.13; do
    case "$cand" in
      */*) [ -x "$cand" ] || continue ;;
      *) cand=$(command -v "$cand" 2>/dev/null) || continue ;;
    esac
    if py_ok "$cand"; then PY=$cand; return 0; fi
  done
  UV=$(command -v uv 2>/dev/null)
  for cand in "$HOME/.local/bin/uv" "$HOME/.cargo/bin/uv"; do
    if [ -z "$UV" ] && [ -x "$cand" ]; then UV=$cand; fi
  done
  if [ -n "$UV" ]; then
    # From / with no active venv, so that uv doesn't answer with this repository's .venv.
    cand=$(unset VIRTUAL_ENV; cd / && "$UV" python find 3.13 2>/dev/null)
    if [ -n "$cand" ] && py_ok "$cand"; then PY=$cand; return 0; fi
  fi
  return 1
}

python_hints() {
  if [ -n "${TARNWALD_PYTHON:-}" ]; then
    printf '        %s\n' "TARNWALD_PYTHON=$TARNWALD_PYTHON isn't a Python 3.13 for this machine${PROBE:+ (it reports: $PROBE)}."
    return 0
  fi
  if [ "$OS" = Darwin ]; then
    printf '        %s\n' "Install Python 3.13 (Apple Silicon), then run the setup again. Any one of:" \
      "  brew install python@3.13" \
      "  the macOS installer for Python 3.13 from https://www.python.org/downloads/macos/" \
      "  uv python install 3.13   (uv: https://docs.astral.sh/uv/)" \
      "TARNWALD_PYTHON=/path/to/python3.13 picks one the setup doesn't find."
  else
    printf '        %s\n' "Install Python 3.13 with venv, then run the setup again: e.g. sudo apt install python3.13 python3.13-venv," \
      "or: uv python install 3.13. TARNWALD_PYTHON=/path/to/python3.13 picks one the setup doesn't find."
  fi
}

setup_venv() {
  if [ -x .venv/bin/python ] && py_ok .venv/bin/python; then
    ok ".venv: Python $PY_VERSION (kept)"
    return 0
  fi
  if ! find_python; then
    fail "Python 3.13: not found"
    python_hints
    return 1
  fi
  if [ -e .venv ]; then
    note ".venv has no working Python 3.13 for this machine: making it again with $PY"
    "$PY" -m venv --clear .venv
  else
    note "making .venv with $PY (Python $PY_VERSION)"
    "$PY" -m venv .venv
  fi
  if [ $? -ne 0 ] || ! py_ok .venv/bin/python; then
    fail "couldn't make .venv with $PY" "(On Debian or Ubuntu, install python3.13-venv first.)"
    return 1
  fi
  ok ".venv: Python $PY_VERSION ($PY)"
}

# pins_ok: true if .venv has exactly the versions requirements.txt pins; the result or the differences go to
# $TMPD/pins.txt.
pins_ok() {
  .venv/bin/python - requirements.txt > "$TMPD/pins.txt" 2>&1 <<'EOF'
import re
import sys
from importlib import metadata

wrong, count = [], 0
for line in open(sys.argv[1], encoding="utf-8"):
    line = line.split("#", 1)[0].strip()
    if not line:
        continue
    m = re.fullmatch(r"([A-Za-z0-9][A-Za-z0-9._-]*)==(\S+)", line)
    if not m:
        wrong.append(f"can't read {line!r} (expected name==version)")
        continue
    count += 1
    name, want = m.groups()
    try:
        have = metadata.version(name)
    except metadata.PackageNotFoundError:
        have = None
    if have != want:
        wrong.append(f"{name}: {have or 'not installed'}, requirements.txt pins {want}")
print("\n".join(wrong[:6] + ([f"... and {len(wrong) - 6} more"] if len(wrong) > 6 else []))
      if wrong else f"the {count} pinned versions are installed")
sys.exit(1 if wrong else 0)
EOF
}

check_python() {
  if [ ! -x .venv/bin/python ]; then
    fail ".venv: missing" "tools/setup/setup.sh makes it."
    return 1
  fi
  if ! py_ok .venv/bin/python; then
    fail ".venv/bin/python isn't a working Python 3.13 for this machine${PROBE:+ (it reports: $PROBE)}" \
      "tools/setup/setup.sh makes .venv again."
    return 1
  fi
  if .venv/bin/python -c "import bpy, numpy, numba, scipy" > "$TMPD/import.txt" 2>&1; then
    ok ".venv/bin/python (Python $PY_VERSION) imports bpy, numpy, numba and scipy"
  else
    fail '.venv/bin/python -c "import bpy, numpy, numba, scipy" failed:'
    show_tail "$TMPD/import.txt" 4
    return 1
  fi
}

check_pins() {
  if pins_ok; then
    ok "requirements.txt: $(tail -n 1 "$TMPD/pins.txt")"
  else
    fail "requirements.txt: .venv has other versions (tools/setup/setup.sh installs the pinned ones):"
    show_tail "$TMPD/pins.txt" 7
    return 1
  fi
}

# A tiny bpy run: a cube exported to GLB in the temporary directory, then the Cycles render device that
# tools/blender/common.py picks (the GPU through Metal on Apple Silicon, the CPU on Linux).
check_bpy_run() {
  .venv/bin/python - "$TMPD/cube.glb" > "$TMPD/bpy.txt" 2>&1 <<'EOF'
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.join("tools", "blender"))
import bpy
import common

out = sys.argv[1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1.0)
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB")
with open(out, "rb") as f:
    magic = f.read(4)
size = os.path.getsize(out)
if magic != b"glTF" or size < 100:
    sys.exit(f"not a GLB: {magic!r}, {size} bytes")
scene = bpy.context.scene
scene.render.engine = "CYCLES"
device = common.set_cycles_device(scene)
where = "the CPU"
if device == "GPU":
    prefs = bpy.context.preferences.addons["cycles"].preferences
    where = f"the GPU ({prefs.compute_device_type}: {', '.join(d.name for d in prefs.devices if d.use)})"
print(f"RESULT bpy {bpy.app.version_string} exported a cube to GLB ({size} bytes); Cycles renders on {where}")
EOF
  if [ $? -eq 0 ] && grep -q '^RESULT ' "$TMPD/bpy.txt"; then
    ok "$(sed -n 's/^RESULT //p' "$TMPD/bpy.txt")"
  else
    fail "the tiny bpy run (a cube exported to GLB) failed:"
    show_tail "$TMPD/bpy.txt" 6
    return 1
  fi
}

# ---------------------------------------------------------------------------------------------------------------
# Installing
# ---------------------------------------------------------------------------------------------------------------
install_pins() {
  if pins_ok; then
    ok "requirements.txt: $(tail -n 1 "$TMPD/pins.txt") (pip install skipped)"
    return 0
  fi
  note "pip install -r requirements.txt (bpy is a download of several hundred MB)"
  if .venv/bin/python -m pip install --disable-pip-version-check --no-cache-dir --only-binary=:all: -r requirements.txt; then
    ok "requirements.txt installed"
  else
    fail "pip install -r requirements.txt failed (see above)"
    return 1
  fi
}

install_node_modules() {
  if node_modules_ok; then
    ok "node_modules: $(tail -n 1 "$TMPD/node_modules.txt") (npm ci skipped)"
    return 0
  fi
  note "npm ci"
  if npm ci --no-audit --no-fund --include=dev --include=optional; then
    ok "node_modules installed (npm ci)"
  else
    fail "npm ci failed (see above)"
    return 1
  fi
}

install_browser() {
  if [ -n "${PLAYWRIGHT_BROWSERS_PATH:-}" ] && [ -d "$PLAYWRIGHT_BROWSERS_PATH" ]; then
    ok "Playwright's browsers: PLAYWRIGHT_BROWSERS_PATH=$PLAYWRIGHT_BROWSERS_PATH (install skipped)"
    return 0
  fi
  note "npx playwright install chromium"
  if npx --no playwright install chromium; then
    ok "Playwright's Chromium installed"
  else
    fail "npx playwright install chromium failed (see above)"
    return 1
  fi
}

# ---------------------------------------------------------------------------------------------------------------
printf 'Tarnwald setup%s: %s\n' "$([ "$MODE" = check ] && printf ' check')" "$PLATFORM"

if [ "$MODE" = install ]; then
  printf 'Installing\n'
  if [ "$PY_PLATFORM_OK" = 1 ]; then
    if setup_venv; then install_pins; fi
  else
    note "skipping Python: $PY_PLATFORM_WHY"
  fi
  if node_state; then
    if install_node_modules; then install_browser; fi
  else
    note "skipping npm ci and Playwright: they need Node 22.12 or later (see below)"
  fi
fi

printf 'Checking\n'
check_git
if check_node; then
  check_node_modules
  check_browser
fi
if [ "$PY_PLATFORM_OK" = 1 ]; then
  if check_python; then
    check_pins
    check_bpy_run
  fi
else
  fail "Python tools: $PY_PLATFORM_WHY"
fi

if [ "$FAILS" -eq 0 ]; then
  printf 'All checks passed. Next: npm test, npm run typecheck, npm run smoke.\n'
  exit 0
fi
printf '%d problem(s): see FAIL above.\n' "$FAILS"
exit 1
