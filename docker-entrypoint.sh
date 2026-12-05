#!/bin/sh
set -eu
if [ "${1:-}" != demo ]; then
  echo 'This image supports demo mode only.' >&2
  exit 1
fi
exec node /app/dist/bin.js "$@" --host 0.0.0.0 --no-open
