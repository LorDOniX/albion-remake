#!/bin/sh
# tools/dosbox/capture.sh <out.png>: one frame of only the DOSBox window (bounds from window.js, ×2 on Retina).
set -e
out=${1:?usage: capture.sh out.png}
here=$(dirname "$0")
bounds=$(osascript -l JavaScript "$here/window.js" | head -1 | sed 's/.*{\(.*\)}.*/\1/')
[ -n "$bounds" ] && [ "$bounds" != none ] || { echo 'DOSBox window not found' >&2; exit 1; }
value() { echo "$bounds" | tr ',' '\n' | grep "\"$1\"" | cut -d: -f2; }
x=$(($(value X) * 2)); y=$(($(value Y) * 2)); w=$(($(value Width) * 2)); h=$(($(value Height) * 2))
ffmpeg -hide_banner -loglevel fatal -f avfoundation -pixel_format bgr0 -framerate 30 -i 'Capture screen 0' \
  -frames:v 1 -vf "crop=$w:$h:$x:$y" -y "$out"
echo "$out"
