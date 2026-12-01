#!/usr/bin/env bash
# `just bench-direct-link`: measures how late a Phone's Pitch readings reach
# the Stage over the WebSocket relay alone and over a Direct link (ADR 0010),
# on a Phone link with loss and jitter, and prints p50/p95/p99/max per
# condition (e2e/bench/directLink.bench.ts).
#
# Everything runs in one privileged Playwright container, so nothing on this
# machine's network changes: the Phone's Chromium gets a network namespace of
# its own behind a veth pair with `tc netem` on both ends (its Wi-Fi hop,
# both ways), the server and the Stage's Chromium share the container's
# namespace, unimpaired (e2e/bench/inContainer.sh). The release binary
# (`just build`) and the host's `ip` and `tc` run in it through the host's
# loader. Extra arguments go to `playwright test`. Set
# OPENSTAR_BENCH_SECONDS to record longer than 20 s per run.
#
# Needs Docker, the release binary, the openstar-harness binary
# (`just harness-build`) and e2e/node_modules (`just e2e-install`).
set -euo pipefail

# The same image as scripts/e2e.sh.
readonly PLAYWRIGHT_IMAGE="mcr.microsoft.com/playwright:v1.64.1-noble@sha256:2f05f8a734509a7b3f26a912639488ee08f58a7b292d14d62271bcff9038768f"

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
binary="${CARGO_TARGET_DIR:-$root/target}/release/openstar"
harness="${CARGO_TARGET_DIR:-$root/target}/debug/openstar-harness"
[ -x "$binary" ] || { echo "bench: $binary is missing: run 'just build'" >&2; exit 1; }
[ -x "$harness" ] || { echo "bench: $harness is missing: run 'just harness-build'" >&2; exit 1; }
[ -d "$root/e2e/node_modules" ] || { echo "bench: run 'just e2e-install'" >&2; exit 1; }
command -v docker >/dev/null || { echo "bench: docker is not installed" >&2; exit 1; }
ip_tool="$(readlink -f "$(command -v ip)")"
tc_tool="$(readlink -f "$(command -v tc)")"
libraries="$(dirname "$(readlink -f /lib64/ld-linux-x86-64.so.2)")"

work="$(mktemp -d "${TMPDIR:-/tmp}/openstar-bench.XXXXXX")"
trap 'rm -rf "$work"' EXIT
mkdir "$work/appdata"
"$harness" fixture-library "$work/songs" >/dev/null

docker run --rm --init --privileged \
  -e HOME=/tmp \
  -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
  -e OPENSTAR_BENCH_SECONDS="${OPENSTAR_BENCH_SECONDS:-20}" \
  -v "$root/e2e:/e2e" -w /e2e \
  -v "$work:/work" \
  -v "$binary:/opt/openstar:ro" \
  -v "$ip_tool:/opt/ip:ro" \
  -v "$tc_tool:/opt/tc:ro" \
  -v "$libraries:/hostlib:ro" \
  "$PLAYWRIGHT_IMAGE" \
  bash /e2e/bench/inContainer.sh "$@"
