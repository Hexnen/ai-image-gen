#!/bin/sh
# retry.sh <log> <cmd...>: wait for >= 3.8 GB available RAM, run cmd; repeat if the RAM watchdog stopped it (exit 3), up to 40 tries
log=$1; shift
for t in $(seq 1 400); do
  sh "$(dirname "$0")/waitram.sh" "${NEED:-4600}" 600 >/dev/null || continue
  "$@" >>"$log" 2>&1; c=$?
  echo "[retry] try $t exit $c" >>"$log"
  [ $c -ne 3 ] && exit $c
done
exit 9
