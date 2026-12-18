#!/bin/sh
# Tests for tools/cpu.sh (POSIX sh: Linux and macOS). About 30 s.
#   sh tools/test/test_cpu.sh
#   CPU_SH="bash --posix" sh tools/test/test_cpu.sh     run cpu.sh with another shell (default: its #!/bin/sh)
# Runs with a private TMPDIR, so it neither waits for nor blocks real jobs. Exit 1 if any check fails.
ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
CPU=$ROOT/tools/cpu.sh
T=$(mktemp -d "${TMPDIR:-/tmp}/tarnwald-cpu-test.XXXXXX") || exit 1
trap 'rm -rf "$T"' EXIT
TMPDIR=$T
export TMPDIR
SLOT0=$T/tarnwald-cpu-slot-0
fails=0
pass() { echo "ok    $1"; }
fail() { echo "FAIL  $1"; fails=$((fails + 1)); }
check() { if [ "$1" = "$2" ]; then pass "$3"; else fail "$3 (got '$1', want '$2')"; fi; }
now() { date +%s; }
wait_for() {  # wait_for FILE: up to 5 s
  n=0
  while [ ! -s "$1" ] && [ "$n" -lt 50 ]; do sleep 0.1; n=$((n + 1)); done
  [ -s "$1" ]
}

echo "cpu.sh tests (TMPDIR=$T, shell: ${CPU_SH:-$(head -n 1 "$CPU" | cut -c3-)})"

# --- exit codes pass through ------------------------------------------------------------------
CPU_SLOTS=1 $CPU_SH "$CPU" true; check $? 0 "exit 0 passes through"
CPU_SLOTS=1 $CPU_SH "$CPU" false; check $? 1 "exit 1 passes through"
CPU_SLOTS=1 $CPU_SH "$CPU" sh -c 'exit 7'; check $? 7 "exit 7 passes through"
CPU_SLOTS=1 $CPU_SH "$CPU" "$T/no-such-command" 2>/dev/null; check $? 127 "missing command exits 127"
$CPU_SH "$CPU" 2>/dev/null; check $? 2 "no command: usage error"
CPU_SLOTS=abc $CPU_SH "$CPU" true 2>/dev/null; check $? 2 "bad CPU_SLOTS rejected"
check "$(ls "$T" | grep -c tarnwald-cpu-slot)" 0 "no lock left behind"

# --- output and arguments, nice level -----------------------------------------------------------
check "$(CPU_SLOTS=1 $CPU_SH "$CPU" printf '%s|' 'a b' "c'd" '')" "a b|c'd||" "arguments pass through unchanged"
base=$(ps -o nice= -p $$ | tr -d ' ')
want=$((base + 10)); [ "$want" -le 19 ] || want=19
check "$(CPU_SLOTS=1 $CPU_SH "$CPU" sh -c 'ps -o nice= -p $$' | tr -d ' ')" "$want" "runs at nice +10"

# --- default slot count: three quarters of the cores, at least 2 --------------------------------
cores=$(nproc 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || getconf _NPROCESSORS_ONLN)
want=$(( (cores * 3 + 2) / 4 )); [ "$want" -ge 2 ] || want=2
# Fill every default slot with 3 s sleepers; one more job must then wait for a free slot.
i=0; pids=
while [ "$i" -lt "$want" ]; do (unset CPU_SLOTS; $CPU_SH "$CPU" sleep 3) & pids="$pids $!"; i=$((i + 1)); done
sleep 1
check "$(ls -d "$T"/tarnwald-cpu-slot-[0-9]* 2>/dev/null | wc -l | tr -d ' ')" "$want" "default slots: $want for $cores cores"
t0=$(now); (unset CPU_SLOTS; $CPU_SH "$CPU" true); dt=$(( $(now) - t0 ))
if [ "$dt" -ge 1 ]; then pass "job $((want + 1)) waited for a free slot (${dt}s)"; else fail "job $((want + 1)) did not wait"; fi
wait $pids

# --- concurrency is really limited --------------------------------------------------------------
job() {  # job SLOTS: a 2 s job that records whether another job was running at the same time
  CPU_SLOTS=$1 $CPU_SH "$CPU" sh -c '
    if ! mkdir "$1/running" 2>/dev/null; then echo overlap >> "$1/overlaps"; fi
    sleep 2
    rmdir "$1/running" 2>/dev/null; exit 0' sh "$T"
}
rm -f "$T/overlaps"
t0=$(now); job 1 & a=$!; job 1 & b=$!; wait $a $b; dt=$(( $(now) - t0 ))
if [ "$dt" -ge 4 ]; then pass "CPU_SLOTS=1: two 2 s jobs took ${dt}s (serial)"; else fail "CPU_SLOTS=1: two 2 s jobs took ${dt}s (< 4 s)"; fi
check "$(cat "$T/overlaps" 2>/dev/null | wc -l | tr -d ' ')" 0 "CPU_SLOTS=1: jobs never overlapped"
rm -f "$T/overlaps"
t0=$(now); job 2 & a=$!; job 2 & b=$!; wait $a $b; dt=$(( $(now) - t0 ))
if [ "$dt" -lt 4 ]; then pass "CPU_SLOTS=2: two 2 s jobs took ${dt}s (parallel)"; else fail "CPU_SLOTS=2: two 2 s jobs took ${dt}s (>= 4 s)"; fi
check "$(cat "$T/overlaps" 2>/dev/null | wc -l | tr -d ' ')" 1 "CPU_SLOTS=2: jobs overlapped"
rmdir "$T/running" 2>/dev/null

# --- a killed holder's slot is reclaimed --------------------------------------------------------
rm -f "$T/child"
CPU_SLOTS=1 $CPU_SH "$CPU" sh -c 'echo $$ > "$1/child"; exec sleep 30' sh "$T" & holder=$!
wait_for "$T/child"
check "$(cat "$SLOT0/pid" 2>/dev/null)" "$holder" "lock holds the owner's PID"
kill -9 "$holder"; wait "$holder" 2>/dev/null
kill "$(cat "$T/child")" 2>/dev/null
check "$(cat "$SLOT0/pid" 2>/dev/null)" "$holder" "kill -9 leaves the lock behind"
t0=$(now); CPU_SLOTS=1 $CPU_SH "$CPU" true; rc=$?; dt=$(( $(now) - t0 ))
if [ "$rc" -eq 0 ] && [ "$dt" -le 1 ]; then pass "dead owner's slot reclaimed at once (${dt}s)"; else fail "dead owner's slot: rc=$rc after ${dt}s"; fi
check "$(ls "$T" | grep -c tarnwald-cpu-slot)" 0 "no lock left behind after reclaiming"

# A lock with no PID (owner died right after mkdir) is reclaimed once it is over a minute old.
mkdir "$SLOT0" && touch -t 202001010000 "$SLOT0"
t0=$(now); CPU_SLOTS=1 $CPU_SH "$CPU" true; rc=$?; dt=$(( $(now) - t0 ))
if [ "$rc" -eq 0 ] && [ "$dt" -le 1 ]; then pass "old PID-less lock reclaimed (${dt}s)"; else fail "old PID-less lock: rc=$rc after ${dt}s"; fi
# ... but a fresh one is respected (it may be an owner about to write its PID).
mkdir "$SLOT0"
( sleep 3; rmdir "$SLOT0" ) & r=$!
t0=$(now); CPU_SLOTS=1 $CPU_SH "$CPU" true; dt=$(( $(now) - t0 ))
if [ "$dt" -ge 2 ]; then pass "fresh PID-less lock respected (waited ${dt}s)"; else fail "fresh PID-less lock was taken after ${dt}s"; fi
wait $r

# --- cleanup on TERM and INT -----------------------------------------------------------------
CPU_SLOTS=1 $CPU_SH "$CPU" sleep 1 & holder=$!
wait_for "$SLOT0/pid"
kill -TERM "$holder"; wait "$holder" 2>/dev/null; rc=$?
check "$rc" 143 "TERM: exits 143 once the command ends"
if [ -e "$SLOT0" ]; then fail "TERM: lock left behind"; else pass "TERM: lock removed"; fi

# A waiting caller that gets TERM exits without taking a slot.
CPU_SLOTS=1 $CPU_SH "$CPU" sleep 4 & holder=$!
wait_for "$SLOT0/pid"
CPU_SLOTS=1 $CPU_SH "$CPU" true & waiter=$!
sleep 1; kill -TERM "$waiter"; wait "$waiter" 2>/dev/null; rc=$?
check "$rc" 143 "TERM while waiting: exits 143"
check "$(cat "$SLOT0/pid" 2>/dev/null)" "$holder" "TERM while waiting: holder keeps its slot"
wait "$holder"

# INT as from Ctrl-C (sent to the command and to cpu.sh). Background jobs of a script start with INT
# ignored, so perl resets it to the default before running cpu.sh.
if command -v perl >/dev/null 2>&1; then
  rm -f "$T/child"
  CPU_SLOTS=1 perl -e '$SIG{INT} = "DEFAULT"; exec @ARGV or die' $CPU_SH "$CPU" sh -c 'echo $$ > "$1/child"; exec sleep 10' sh "$T" & holder=$!
  wait_for "$T/child"
  t0=$(now); kill -INT "$(cat "$T/child")" "$holder"; wait "$holder"; rc=$?; dt=$(( $(now) - t0 ))
  check "$rc" 130 "INT: exits 130"
  if [ "$dt" -le 2 ]; then pass "INT: stops at once (${dt}s)"; else fail "INT: took ${dt}s"; fi
  if [ -e "$SLOT0" ]; then fail "INT: lock left behind"; else pass "INT: lock removed"; fi
else
  echo "skip  INT test (no perl)"
fi

if [ "$fails" -eq 0 ]; then echo "all cpu.sh tests passed"; exit 0; fi
echo "$fails cpu.sh test(s) failed"
exit 1
