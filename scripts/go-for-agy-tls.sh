#!/usr/bin/env bash
# The Go that builds native/agy-tls (PP-655): Go's development tree at the commit agy 1.5.30's own Go was taken from
# (agy says go1.28-20261207-RC00). Its ClientHello is Go 1.28's, which no released Go sends yet: the groups P-384 and P-521
# before X25519 and P-256, a P-384 key share beside X25519MLKEM768, a GREASE encrypted_client_hello, and no
# signature_algorithms_cert. Measured on the devbox on 2026-12-13: agy-tls built with it gives agy's JA4
# t13d1312h1_f57a46bbacb6_3f0b252f59a9 and JA3 byte for byte; Go 1.27 gives t13d1312h1_f57a46bbacb6_f50d94e863eb.
#
#   scripts/go-for-agy-tls.sh [folder]   -> prints the GOROOT (default .cache/go-agy-tls), building it the first time
#
# The source is GitHub's archive of golang/go at that commit, built with make.bash; the Go on PATH (1.24 or later)
# bootstraps it. A folder that already holds this commit's build is used as it is (CI keeps it between runs).
set -euo pipefail

GO_COMMIT=9013abea94e8f1591415123c1580d87e7568864f

root="$(cd "$(dirname "$0")/.." && pwd)"
dest="${1:-${AGY_TLS_GOROOT:-$root/.cache/go-agy-tls}}"

if [ -x "$dest/bin/go" ] && [ "$(cat "$dest/.agy-tls-commit" 2>/dev/null)" = "$GO_COMMIT" ]; then
    echo "$dest"
    exit 0
fi

bootstrap="${GOROOT_BOOTSTRAP:-$(go env GOROOT)}"

# Built where it stays (its tools find their GOROOT from where they are); marked only once make.bash has passed.
rm -rf "$dest"
mkdir -p "$dest"
curl -fsSL "https://github.com/golang/go/archive/$GO_COMMIT.tar.gz" | tar -xz -C "$dest" --strip-components=1
# A tree with no .git says its version in VERSION: a development version, so go.mod's `go 1.28` is met.
printf 'go1.28-devel_%s\n' "${GO_COMMIT:0:8}" > "$dest/VERSION"
(cd "$dest/src" && GOROOT_BOOTSTRAP="$bootstrap" ./make.bash >&2)
echo "$GO_COMMIT" > "$dest/.agy-tls-commit"
echo "$dest"
