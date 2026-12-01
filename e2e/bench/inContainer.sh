#!/usr/bin/env bash
# The container half of scripts/bench-direct-link.sh: gives the Phone a
# network namespace of its own behind a veth pair (10.9.0.2 there, 10.9.0.1
# here), starts the server here, and runs the benchmark
# (e2e/bench/directLink.bench.ts), which sets `tc netem` on both ends of the
# veth for each condition. The image has no `ip` or `tc`, and its glibc is
# older than the server's, so the host's `ip`, `tc` and `openstar` run
# through the host's loader and libraries, mounted at /hostlib.
set -euo pipefail

loader=(/hostlib/ld-linux-x86-64.so.2 --library-path /hostlib)
ip() { "${loader[@]}" /opt/ip "$@"; }
in_phone() { ip netns exec phone "$@"; }

ip link set lo up
ip netns add phone
ip link add vlan type veth peer name vphone
ip link set vphone netns phone
ip addr add 10.9.0.1/24 dev vlan
ip link set vlan up
in_phone "${loader[@]}" /opt/ip link set lo up
in_phone "${loader[@]}" /opt/ip addr add 10.9.0.2/24 dev vphone
in_phone "${loader[@]}" /opt/ip link set vphone up

port=8080
pin=1234
env -i PATH="$PATH" HOME=/work \
  OPENSTAR_PORT="$port" \
  OPENSTAR_APPDATA_DIR=/work/appdata \
  OPENSTAR_SONGS_DIR=/work/songs \
  OPENSTAR_ADMIN_PIN="$pin" \
  OPENSTAR_YTDLP_AUTOUPDATE=false \
  "${loader[@]}" /opt/openstar >/work/openstar.log 2>&1 &
for _ in $(seq 300); do
  curl -fsS -o /dev/null "http://127.0.0.1:$port/healthz" 2>/dev/null && break
  sleep 0.1
done
curl -fsS -o /dev/null "http://127.0.0.1:$port/healthz" || { cat /work/openstar.log >&2; exit 1; }

status=0
OPENSTAR_E2E_BASE_URL="http://127.0.0.1:$port" \
  OPENSTAR_E2E_ADMIN_PIN="$pin" \
  OPENSTAR_E2E_USDB_URL="http://127.0.0.1:9" \
  OPENSTAR_BENCH_PORT="$port" \
  OPENSTAR_BENCH_IP="${loader[*]} /opt/ip" \
  OPENSTAR_BENCH_TC="${loader[*]} /opt/tc" \
  node node_modules/@playwright/test/cli.js test -c bench/playwright.config.ts "$@" || status=$?
chown -R "${HOST_UID:-0}:${HOST_GID:-0}" test-results 2>/dev/null || true
exit "$status"
