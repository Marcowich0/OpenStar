# syntax=docker/dockerfile:1
# check=skip=FromPlatformFlagConstDisallowed
#
# The Song maker (docs/song-maker.md): UltraSinger behind one small HTTP
# endpoint (server.py), which OpenStar sends a video's sound to and gets the
# Song's text back from. Its own image, because PyTorch with CUDA is about
# ten times OpenStar's size and most Libraries never need it.
#
# One image for a GPU and for the CPU: UltraSinger's uv.lock pins PyTorch's
# CUDA 12.8 build, which also runs without a GPU, only slower.
#
# UltraSinger is pinned by commit and its packages by its own uv.lock (every
# one with a hash). The commit is bumped by hand: a new UltraSinger changes
# the texts it writes, so listen to one before you bump it.

FROM --platform=linux/amd64 ghcr.io/astral-sh/uv:0.14.0@sha256:63f073253f2826c7776cfd6072c08003422c4ada0ed87c7edc734ad2358f2c7f AS uv

FROM --platform=linux/amd64 python:3.12-slim-trixie@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14 AS runtime
RUN apt-get update \
    && apt-get upgrade -y \
    && apt-get install -y --no-install-recommends ca-certificates ffmpeg git \
    && rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv
# https://github.com/rakuri255/UltraSinger, MIT; its LICENSE stays in /opt/ultrasinger.
ARG ULTRASINGER_COMMIT=fc6877531dace230b6119a7014d738197821f266
RUN git init -q /opt/ultrasinger \
    && cd /opt/ultrasinger \
    && git fetch -q --depth 1 https://github.com/rakuri255/UltraSinger.git "${ULTRASINGER_COMMIT}" \
    && git checkout -q FETCH_HEAD \
    && rm -rf .git
# A few packages have no wheel (antlr, julius): the compiler is there for
# this one step only.
RUN --mount=type=cache,id=openstar-song-maker-uv,target=/root/.cache/uv \
    apt-get update \
    && apt-get install -y --no-install-recommends gcc g++ libc6-dev \
    && cd /opt/ultrasinger \
    && UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never uv sync --frozen --no-dev --no-install-project \
    && apt-get purge -y --auto-remove gcc g++ libc6-dev \
    && rm -rf /var/lib/apt/lists/*
COPY server.py /opt/song-maker/server.py
# The AI models are fetched on the first Song (about 5 GB) and kept here.
# HOME is there too: every library's own cache follows it, for any `user:`.
RUN mkdir -p /models && chmod 0777 /models
# CTranslate2 (Whisper) looks for cuBLAS and cuDNN by name: the ones that
# came with PyTorch.
ENV HOME=/models \
    LD_LIBRARY_PATH=/opt/ultrasinger/.venv/lib/python3.12/site-packages/nvidia/cublas/lib:/opt/ultrasinger/.venv/lib/python3.12/site-packages/nvidia/cudnn/lib \
    PATH=/opt/ultrasinger/.venv/bin:$PATH \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1
USER 1000:1000
VOLUME ["/models"]
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=10s --start-period=120s --start-interval=2s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8081/health', timeout=5)"]
ENTRYPOINT ["python", "/opt/song-maker/server.py"]
