#!/bin/sh
# Run a CPU-heavy command (Blender render/bake, erosion, world build, headless-browser smoke test) under a
# machine-wide semaphore so parallel builders don't starve each other's CPU.
#   tools/cpu.sh .venv/bin/python tools/blender/car/build_car.py
# Exit code is the command's; it runs at `nice -n 10`. Waits (polling every 2 s) until a slot is free.
#
# Slots: CPU_SLOTS if set, otherwise three quarters of the cores (nproc on Linux, sysctl hw.ncpu on macOS),
# rounded, at least 2.
# Locks: a slot is the directory ${TMPDIR:-/tmp}/tarnwald-cpu-slot-<n> (mkdir is atomic) holding the
# owner's PID in "pid". It is removed on exit, INT, TERM and HUP; a slot whose owner is gone (kill -9, crash)
# is reclaimed by the next caller. Callers share slots only if they share TMPDIR (on macOS: per user).
# POSIX sh: runs under dash, bash 3.2 (macOS) and later; no flock.

if [ $# -eq 0 ]; then
  echo "usage: tools/cpu.sh <command> [args...]" >&2
  exit 2
fi

if [ -n "${CPU_SLOTS:-}" ]; then
  case $CPU_SLOTS in
    *[!0-9]*) echo "cpu.sh: CPU_SLOTS must be a positive integer, not '$CPU_SLOTS'" >&2; exit 2 ;;
  esac
  if [ "$CPU_SLOTS" -lt 1 ]; then echo "cpu.sh: CPU_SLOTS must be at least 1" >&2; exit 2; fi
  slots=$CPU_SLOTS
else
  cores=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN 2>/dev/null)
  case $cores in ''|*[!0-9]*) cores=4 ;; esac
  slots=$(( (cores * 3 + 2) / 4 ))
  [ "$slots" -ge 2 ] || slots=2
fi

base=${TMPDIR:-/tmp}
base=${base%/}
if [ ! -d "${base:-/}" ] || [ ! -w "${base:-/}" ]; then
  echo "cpu.sh: lock directory '${base:-/}' is not a writable directory (check TMPDIR)" >&2
  exit 2
fi
prefix=$base/tarnwald-cpu-slot-

# alive PID: is that process running? (A zombie counts as gone; without ps, kill -0 decides.)
alive() {
  case $1 in ''|*[!0-9]*) return 1 ;; esac
  st=$(ps -o stat= -p "$1" 2>/dev/null)
  case $? in
    0) case $st in *Z*) return 1 ;; esac; return 0 ;;
    127) kill -0 "$1" 2>/dev/null; return ;;
    *) return 1 ;;
  esac
}

# older_than_a_minute PATH
older_than_a_minute() {
  [ -n "$(find "$1" -prune -mmin +1 2>/dev/null)" ]
}

# stale DIR: is the lock DIR left behind by an owner that is gone?
stale() {
  owner=$(cat "$1/pid" 2>/dev/null)
  if [ -n "$owner" ]; then
    if alive "$owner"; then return 1; fi
    return 0
  fi
  # No PID: normally an owner between mkdir and writing it. Gone only if the lock is over a minute old.
  older_than_a_minute "$1"
}

# reclaim DIR: remove the stale lock DIR, one caller at a time (DIR.reclaim guards the check-and-remove).
reclaim() {
  if ! mkdir "$1.reclaim" 2>/dev/null; then
    # Someone else is reclaiming it, or a reclaimer died here: clear a guard that is over a minute old.
    if older_than_a_minute "$1.reclaim"; then rmdir "$1.reclaim" 2>/dev/null; fi
    return 1
  fi
  if stale "$1"; then rm -rf "$1"; fi
  rmdir "$1.reclaim" 2>/dev/null
  return 0
}

held=
release() {
  if [ -n "$held" ]; then
    owner=$(cat "$held/pid" 2>/dev/null)
    if [ -z "$owner" ] || [ "$owner" = "$$" ]; then rm -rf "$held"; fi
    held=
  fi
}
trap release EXIT
# Release, then die of the same signal so callers see it (exit status 128 + n).
trap 'release; trap - INT; kill -INT $$' INT
trap 'release; trap - TERM; kill -TERM $$' TERM
trap 'release; trap - HUP; kill -HUP $$' HUP

# take SLOT: try to lock slot SLOT (reclaiming it first if its owner is gone).
take() {
  if mkdir "$prefix$1" 2>/dev/null; then
    held=$prefix$1
    echo $$ > "$held/pid"
    return 0
  fi
  if stale "$prefix$1" && reclaim "$prefix$1" && mkdir "$prefix$1" 2>/dev/null; then
    held=$prefix$1
    echo $$ > "$held/pid"
    return 0
  fi
  return 1
}

while :; do
  i=0
  while [ "$i" -lt "$slots" ]; do
    if take "$i"; then break 2; fi
    i=$((i + 1))
  done
  sleep 2
done

nice -n 10 "$@"
rc=$?
release
exit $rc
