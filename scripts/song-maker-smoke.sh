#!/usr/bin/env bash
# Builds the Song maker's image and checks that it starts: the server answers
# as a user without a home, UltraSinger and its packages load, and ffmpeg is
# there. It makes no Song (that fetches gigabytes of models).
#
# Usage: scripts/song-maker-smoke.sh [image tag]. Needs Docker.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
tag="${1:-openstar-song-maker:local}"

docker build --label "org.opencontainers.image.source=https://github.com/marcowich0/openstar" \
    -t "$tag" "$root/song-maker"

container="$(docker run -d --rm --network none --user 99:100 "$tag")"
trap 'docker rm -f "$container" >/dev/null 2>&1 || true' EXIT
for _ in $(seq 90); do
    health="$(docker inspect -f '{{.State.Health.Status}}' "$container" 2>/dev/null || echo gone)"
    [[ "$health" == healthy || "$health" == gone ]] && break
    sleep 1
done
if [[ "$health" != healthy ]]; then
    echo "song-maker: the server did not become healthy ($health)" >&2
    docker logs "$container" >&2 || true
    exit 1
fi
docker exec "$container" ffmpeg -hide_banner -version >/dev/null
docker exec -w /opt/ultrasinger/src "$container" python -c \
    'import demucs, whisperx, UltraSinger' >/dev/null
echo "song-maker: $tag is in order"
