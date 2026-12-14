#!/bin/sh
set -eu
cd "$(dirname "$0")"
sha256sum -c protocol/SHA256SUMS
bash script/build-frontends.sh
arch=$(go env GOARCH)
case "$(go env GOOS)-$arch" in linux-amd64|linux-arm64) ;; *) echo 'Requires Linux amd64 or arm64'; exit 2 ;; esac
mkdir -p dist
CGO_ENABLED=1 go build -trimpath -o dist/wushang-dashboard ./cmd/dashboard
(cd dist && sha256sum wushang-dashboard > SHA256SUMS)
tar -czf "dist/wushang-dashboard-linux-$arch.tar.gz" README.md SECURITY.md LICENSE NOTICE docs -C dist wushang-dashboard SHA256SUMS
