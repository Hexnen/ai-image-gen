#!/bin/sh
# waitram.sh <MB> <seconds>: wait until available RAM >= MB (prints it), exit 1 on timeout
need=${1:-3000}; secs=${2:-170}; end=$(( $(date +%s) + secs ))
while [ $(date +%s) -lt $end ]; do
  f=$(powershell -NoProfile -Command "[int]((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1024)")
  [ "$f" -ge "$need" ] && { echo "free $f"; exit 0; }
  sleep 5
done
echo "low $f"; exit 1
