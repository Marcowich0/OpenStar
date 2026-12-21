"""Tests for server.py with a stand-in for UltraSinger: no model, no GPU.

Run by `just song-maker-check`: `python3 -m unittest discover -s song-maker`.
"""

import http.client
import json
import os
import socket
import subprocess
import sys
import tempfile
import textwrap
import time
import unittest
from pathlib import Path

SERVER = Path(__file__).with_name("server.py")

# What it does depends on the audio's bytes, which are its instructions.
STAND_IN = textwrap.dedent(
    """
    import sys, time
    from pathlib import Path
    args = sys.argv[1:]
    out = Path(args[args.index("-o") + 1], "Unknown Artist - song")
    out.mkdir()
    todo = Path(args[args.index("-i") + 1]).read_text()
    print("\\x1b[92m[UltraSinger]\\x1b[0m Separating vocals from audio with demucs", flush=True)
    sys.stderr.write(" 50%|#####     |\\r")
    sys.stderr.flush()
    if todo == "hang":
        Path(__file__).with_name("pid").write_text(str(__import__("os").getpid()))
        time.sleep(600)
    if todo == "memory":
        print("whisper ran out of GPU memory; use --whisper large-v2")
        sys.exit(1)
    time.sleep(2.5)
    notes = "" if todo == "silence" else ": 0 4 0 la \\n"
    (out / "song.txt").write_text("#ARGS:" + " ".join(args) + "\\n" + notes + "E")
    """
)


def free_port() -> int:
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


class ServerTest(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        stand_in = self.folder / "UltraSinger.py"
        stand_in.write_text(STAND_IN)
        self.port = free_port()
        environment = {
            **os.environ,
            "SONG_MAKER_PORT": str(self.port),
            "SONG_MAKER_ULTRASINGER": str(stand_in),
        }
        self.server = subprocess.Popen(
            [sys.executable, str(SERVER)], env=environment, stderr=subprocess.DEVNULL
        )
        self.addCleanup(self.server.wait)
        self.addCleanup(self.server.terminate)
        deadline = time.monotonic() + 20
        while True:
            try:
                status, body = self.request("GET", "/health")
                break
            except ConnectionRefusedError:
                self.assertLess(time.monotonic(), deadline, "the server never started")
                time.sleep(0.05)
        self.assertEqual((status, json.loads(body)["device"]), (200, "cpu"))

    def request(self, method: str, path: str, body: bytes | None = None):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        try:
            connection.request(method, path, body)
            response = connection.getresponse()
            return response.status, response.read()
        finally:
            connection.close()

    def make(self, todo: str, query: str = "") -> list[dict]:
        status, body = self.request("POST", f"/make{query}", todo.encode())
        self.assertEqual(status, 200)
        return [json.loads(line) for line in body.splitlines()]

    def test_a_song_is_made_with_progress_on_the_way(self) -> None:
        *progress, last = self.make("sing", "?language=da")
        self.assertEqual(last["type"], "done")
        self.assertIn(": 0 4 0 la", last["text"])
        self.assertIn("--language da", last["text"])
        self.assertIn("--force_cpu", last["text"])
        self.assertTrue(progress)
        self.assertTrue(all(line["type"] == "progress" for line in progress))
        # Halfway through separating the vocals.
        self.assertEqual(progress[-1]["percent"], 18)

    def test_a_failure_says_why(self) -> None:
        self.assertEqual(self.make("memory")[-1], {"type": "failed", "reason": "outOfMemory"})
        self.assertEqual(self.make("silence")[-1], {"type": "failed", "reason": "noSinging"})

    def test_a_bad_request_is_refused(self) -> None:
        self.assertEqual(self.request("POST", "/make?language=--x", b"sing")[0], 400)
        self.assertEqual(self.request("POST", "/make", b"")[0], 400)
        self.assertEqual(self.request("GET", "/other")[0], 404)

    def test_closing_the_connection_kills_ultrasinger_and_frees_the_place(self) -> None:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=30)
        connection.request("POST", "/make", b"hang")
        response = connection.getresponse()
        self.assertIn(b"progress", response.readline())
        pid_file = self.folder / "pid"
        deadline = time.monotonic() + 20
        while not (pid_file.exists() and pid_file.read_text()):
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.05)
        response.close()
        connection.close()
        while alive(int(pid_file.read_text())):
            self.assertLess(time.monotonic(), deadline, "UltraSinger still runs")
            time.sleep(0.05)
        self.assertEqual(self.make("sing")[-1]["type"], "done")


if __name__ == "__main__":
    unittest.main()
