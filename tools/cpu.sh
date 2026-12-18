#!/usr/bin/env bash
# Run a CPU-heavy command (Blender render/bake, erosion, headless-browser smoke test) under a
# machine-wide 3-slot semaphore so parallel builders don't starve each other's CPU.
#   tools/cpu.sh .venv/bin/python tools/blender/car/build.py
# Exit code is the command's. Waits (polling every 2 s) until a slot is free.
SLOTS=${CPU_SLOTS:-3}
while true; do
  for ((i = 0; i < SLOTS; i++)); do
    exec {fd}>"/tmp/tarnwald-cpu-$i.lock"
    if flock -n "$fd"; then
      nice -n 10 "$@"
      rc=$?
      flock -u "$fd"
      exec {fd}>&-
      exit $rc
    fi
    exec {fd}>&-
  done
  sleep 2
done
