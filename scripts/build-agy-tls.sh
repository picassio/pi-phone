#!/usr/bin/env bash
# Builds native/agy-tls (PP-559), Google Antigravity's requests on Go's TLS, for one platform:
#   scripts/build-agy-tls.sh android-arm64   -> native/android-arm64/agy-tls/agy-tls (the APK's runtime)
#   scripts/build-agy-tls.sh linux-x64       -> native/linux-x64/agy-tls/agy-tls     (the server edition, CI's tests)
#   scripts/build-agy-tls.sh linux-arm64     -> native/linux-arm64/agy-tls/agy-tls
# Built with the Go of scripts/go-for-agy-tls.sh (Go 1.28's development tree, made the first time with the Go on PATH,
# 1.24 or later; AGY_TLS_GOROOT names another folder for it), whose ClientHello is agy 1.5.30's (PP-655). Static, no cgo,
# stripped, the same input giving the same file.
set -euo pipefail

target="${1:?usage: build-agy-tls.sh android-arm64|linux-x64|linux-arm64}"
case "$target" in
    android-arm64) goos=android goarch=arm64 ;;
    linux-x64) goos=linux goarch=amd64 ;;
    linux-arm64) goos=linux goarch=arm64 ;;
    *) echo "unknown target: $target" >&2; exit 2 ;;
esac

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/native/$target/agy-tls/agy-tls"
goroot="$(bash "$root/scripts/go-for-agy-tls.sh")"
export GOROOT="$goroot" PATH="$goroot/bin:$PATH" GOTOOLCHAIN=local
mkdir -p "$(dirname "$out")"
cd "$root/native/agy-tls"
CGO_ENABLED=0 GOOS="$goos" GOARCH="$goarch" go build -trimpath -buildvcs=false -ldflags="-s -w" -o "$out" .
echo "built $out ($(go version))"
