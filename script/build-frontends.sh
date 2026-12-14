#!/bin/bash

# Build the admin and user frontends from source and drop the artifacts into
# cmd/dashboard/{admin,user}-dist, which cmd/dashboard/main.go embeds.
#
set -euo pipefail

ROOT_DIR="$(realpath "$(dirname "${BASH_SOURCE[0]}")/..")"
ADMIN_SRC="$ROOT_DIR/admin-frontend"
USER_SRC="$ROOT_DIR/user-frontend"


require_dir() {
  if [ ! -d "$1" ]; then
    echo "error: $1 not found" >&2
    exit 1
  fi
}

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "error: $1 is required but not installed" >&2
    exit 1
  fi
}

install_dist() {
  local src="$1" target="$2"
  test -s "$src/dist/index.html" && test -d "$src/dist/assets" || exit 1
  # Keep the tracked .gitkeep so the embed directory still exists on a fresh
  # clone; only the built assets are replaced.
  case "$target" in "$ROOT_DIR/cmd/dashboard/admin-dist"|"$ROOT_DIR/cmd/dashboard/user-dist") ;; *) exit 1 ;; esac
  test ! -L "$target"
  mkdir -p "$target"
  find "$target" -mindepth 1 ! -name .gitkeep -delete
  cp -r "$src/dist"/. "$target"/
  touch "$target/.gitkeep"
  echo "installed $(basename "$target") from $src/dist"
}

require_dir "$ADMIN_SRC"
require_cmd node
require_cmd npm

echo "==> building admin frontend"
pushd "$ADMIN_SRC" >/dev/null
npm ci --no-audit --no-fund
npm run build
popd >/dev/null
install_dist "$ADMIN_SRC" "$ROOT_DIR/cmd/dashboard/admin-dist"

require_dir "$USER_SRC"
require_cmd pnpm
pushd "$USER_SRC" >/dev/null
pnpm install --frozen-lockfile
pnpm build
popd >/dev/null
install_dist "$USER_SRC" "$ROOT_DIR/cmd/dashboard/user-dist"
