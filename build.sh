#!/bin/sh
set -eu
cd "$(dirname "$0")"
bash script/build-frontends.sh
mkdir -p dist
go build -trimpath -o dist/wushang-dashboard ./cmd/dashboard
