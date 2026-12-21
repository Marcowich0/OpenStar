"""The Song maker: UltraSinger behind one small HTTP endpoint for OpenStar.

`GET /health` answers `{"device": "cuda" | "cpu", "model": "<whisper model>"}`.

`POST /make[?language=<code>]` takes the bytes of an audio file as its body
and answers with one JSON object per line while UltraSinger works:

    {"type": "progress", "percent": 0..100}   at least every HEARTBEAT seconds
    {"type": "done", "text": "<the UltraStar text>"}
    {"type": "failed", "reason": "outOfMemory" | "unknownLanguage" | "noSinging" | "failed"}

The last line is `done` or `failed`. Closing the connection cancels: the
running UltraSinger is killed. Songs are made one at a time, since each one
fills most of a GPU; a second request waits its turn. UltraSinger runs as a
process of its own per Song, so between Songs the GPU's memory is free.

Nothing here is authenticated: keep the port on the compose network, where
only OpenStar reaches it (docs/song-maker.md). Only the standard library, so
UltraSinger's lockfile stays the whole list of packages.
"""

import json
import os
import queue
import re
import select
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

PORT = int(os.environ.get("SONG_MAKER_PORT") or 8081)
MODEL = os.environ.get("SONG_MAKER_MODEL") or "large-v2"
BATCH_SIZE = os.environ.get("SONG_MAKER_BATCH_SIZE") or "16"
COMPUTE_TYPE = os.environ.get("SONG_MAKER_COMPUTE_TYPE") or ""
# What is run per Song; a test puts a stand-in here.
ULTRASINGER = os.environ.get("SONG_MAKER_ULTRASINGER") or "/opt/ultrasinger/src/UltraSinger.py"
# A Song that takes longer than this is given up (a CPU needs its time).
LIMIT_SECONDS = int(os.environ.get("SONG_MAKER_LIMIT_SECONDS") or 5400)

HEARTBEAT = 2.0
MAX_AUDIO_BYTES = 512 * 1024 * 1024
LANGUAGE = re.compile(r"^[a-z]{2,3}$")

ANSI = re.compile(r"\x1b\[[0-9;]*m")
# demucs draws its progress as `" 42%|####"`.
BAR = re.compile(r"^\s*(\d{1,3})%\|")
# What UltraSinger prints as each step starts, and how far the Song is then.
STEPS = [
    ("Separating vocals from audio", 2),
    ("Reduce noise from vocal audio", 35),
    ("Detecting musical key", 40),
    ("Loading whisper", 42),
    ("Transcribing ", 50),
    ("Hyphenate using language", 80),
    ("Pitching with", 85),
    ("Creating midi_segments", 92),
    ("Creating UltraStar file", 96),
]
SEPARATING = (2, 35)
# What in its output says why it failed.
REASONS = [
    ("ran out of GPU memory", "outOfMemory"),
    ("CUDA out of memory", "outOfMemory"),
    ("CUDA failed with error out of memory", "outOfMemory"),
    ("No default align-model for language", "unknownLanguage"),
    ("Unknown language. Try add it", "unknownLanguage"),
]

one_at_a_time = threading.Lock()
device = "cpu"


def log(message: str) -> None:
    print(message, file=sys.stderr, flush=True)


class Tracker:
    """Reads UltraSinger's output: how far it is, and why it failed."""

    def __init__(self) -> None:
        self.percent = 0
        self.reason = "failed"
        self.separating = False

    def line(self, raw: str) -> None:
        line = ANSI.sub("", raw)
        if bar := BAR.match(line):
            if self.separating:
                low, high = SEPARATING
                self.reach(low + min(int(bar[1]), 100) * (high - low) // 100)
            return
        for text, percent in STEPS:
            if text in line:
                self.separating = percent == SEPARATING[0]
                self.reach(percent)
        for text, reason in REASONS:
            if text in line:
                self.reason = reason

    def reach(self, percent: int) -> None:
        # demucs may draw a bar per model: never go back.
        self.percent = max(self.percent, percent)


def read_output(stream, lines: queue.Queue) -> None:
    """Puts each line on `lines`; a progress bar ends its lines with `\\r`."""
    pending = b""
    while chunk := os.read(stream.fileno(), 65536):
        *whole, pending = re.split(rb"[\r\n]", pending + chunk)
        for line in whole:
            if line.strip():
                lines.put(line.decode("utf-8", "replace"))
    if pending.strip():
        lines.put(pending.decode("utf-8", "replace"))
    lines.put(None)


def has_notes(text: str) -> bool:
    return any(line[:2] in (": ", "* ", "F ", "R ", "G ") for line in text.splitlines())


def stop(child: subprocess.Popen) -> None:
    """Kills the whole process group and waits until it is gone."""
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    child.wait()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # A sender that stalls must not hold a thread for ever.
    timeout = 120

    def log_message(self, format: str, *args) -> None:
        if self.path != "/health":
            log(f"{self.command} {self.path} {format % args}")

    def answer(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        if urlsplit(self.path).path == "/health":
            self.answer(200, {"device": device, "model": MODEL})
        else:
            self.answer(404, {})

    def do_POST(self) -> None:
        url = urlsplit(self.path)
        if url.path != "/make":
            return self.answer(404, {})
        language = parse_qs(url.query).get("language", [None])[0]
        if language is not None and not LANGUAGE.match(language):
            return self.answer(400, {})
        length = int(self.headers.get("Content-Length") or 0)
        if not 0 < length <= MAX_AUDIO_BYTES:
            return self.answer(413 if length > 0 else 400, {})
        with tempfile.TemporaryDirectory(prefix="song-", ignore_cleanup_errors=True) as folder:
            audio = Path(folder, "song.flac")
            with audio.open("wb") as file:
                left = length
                while left > 0:
                    chunk = self.rfile.read(min(left, 1 << 20))
                    if not chunk:
                        self.close_connection = True
                        return None
                    file.write(chunk)
                    left -= len(chunk)
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True
            try:
                self.make(Path(folder), audio, language)
            except (OSError, TimeoutError):
                log("the request was cancelled")
        return None

    def send(self, message: dict) -> None:
        self.wfile.write(json.dumps(message).encode() + b"\n")
        self.wfile.flush()

    def check_connected(self) -> None:
        """Raises once OpenStar has closed the connection."""
        readable, _, _ = select.select([self.connection], [], [], 0)
        if readable and self.connection.recv(1, socket.MSG_PEEK) == b"":
            raise ConnectionResetError

    def beat(self, percent: int) -> None:
        self.check_connected()
        self.send({"type": "progress", "percent": percent})

    def make(self, folder: Path, audio: Path, language: str | None) -> None:
        while not one_at_a_time.acquire(timeout=HEARTBEAT):
            self.beat(0)
        try:
            self.send(self.run(folder, audio, language))
        finally:
            one_at_a_time.release()

    def run(self, folder: Path, audio: Path, language: str | None) -> dict:
        out = folder / "out"
        out.mkdir()
        # OpenStar writes the headers itself, so no names are looked up
        # (`tags`: MusicBrainz is never asked). An old format version makes
        # it skip converting the separated tracks, which are not used.
        command = [
            sys.executable, ULTRASINGER, "-i", str(audio), "-o", str(out),
            "--whisper", MODEL, "--whisper_batch_size", BATCH_SIZE,
            "--format_version", "1.0.0", "--metadata_source", "tags", "--disable_karaoke",
        ]  # fmt: skip
        if COMPUTE_TYPE:
            command += ["--whisper_compute_type", COMPUTE_TYPE]
        if language is not None:
            command += ["--language", language]
        if device == "cpu":
            command += ["--force_cpu"]
        started = time.monotonic()
        child = subprocess.Popen(
            command,
            cwd=Path(ULTRASINGER).parent,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            start_new_session=True,
        )
        try:
            lines: queue.Queue = queue.Queue()
            threading.Thread(target=read_output, args=(child.stdout, lines), daemon=True).start()
            tracker = Tracker()
            next_beat = 0.0
            while True:
                try:
                    line = lines.get(timeout=HEARTBEAT)
                    if line is None:
                        break
                    if not BAR.match(ANSI.sub("", line)):
                        log(line)
                    tracker.line(line)
                except queue.Empty:
                    pass
                if time.monotonic() >= next_beat:
                    self.beat(tracker.percent)
                    next_beat = time.monotonic() + HEARTBEAT / 2
                if time.monotonic() - started > LIMIT_SECONDS:
                    log("UltraSinger took too long")
                    return {"type": "failed", "reason": "failed"}
            code = child.wait()
        finally:
            stop(child)
        # With the default karaoke file off there is one text.
        texts = sorted(out.rglob("*.txt"))
        if code != 0 or not texts:
            log(f"UltraSinger ended with {code} and {len(texts)} texts")
            return {"type": "failed", "reason": tracker.reason}
        text = texts[0].read_text("utf-8")
        if not has_notes(text):
            return {"type": "failed", "reason": "noSinging"}
        log(f"made a Song in {time.monotonic() - started:.0f} s")
        return {"type": "done", "text": text}


def find_device() -> str:
    """Asked in a process of its own, so this one never holds the GPU."""
    if os.environ.get("SONG_MAKER_ULTRASINGER"):
        return "cpu"
    found = subprocess.run(
        [sys.executable, "-c", "import torch; print('cuda' if torch.cuda.is_available() else 'cpu')"],
        capture_output=True,
        text=True,
    )
    return "cuda" if found.stdout.strip().endswith("cuda") else "cpu"


def main() -> None:
    global device
    device = find_device()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    server.daemon_threads = True
    # Docker stops a container with SIGTERM.
    signal.signal(signal.SIGTERM, lambda *_: os._exit(0))
    log(f"the Song maker listens on port {server.server_address[1]} ({device}, whisper {MODEL})")
    server.serve_forever()


if __name__ == "__main__":
    main()
