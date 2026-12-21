# Songs are made from videos by UltraSinger, in a container of its own

Accepted, 2026-12-21.

Marc asked for [UltraSinger](https://github.com/rakuri255/UltraSinger) inside OpenStar: search for a title, pick the right video, get a Song. UltraSinger is Python on PyTorch, Demucs and WhisperX: about 9 GB with CUDA, against OpenStar's one slim image. It wants a graphics card, and most Libraries live on USDB texts and never need it.

- **A second, optional container.** `song-maker/` holds UltraSinger at a pinned commit behind a small HTTP server (`server.py`, standard library only). OpenStar knows it only by `OPENSTAR_SONG_MAKER_URL`. Without that setting nothing changes but a line on the Downloads page.
- **It gets sound and answers with a text.** `POST /make` takes audio and streams progress, then the UltraStar text. OpenStar fetches the video, takes out the sound, writes the headers, the Lines and the cover, and moves the folder into the Library, all with the code a Download uses. The container has no access to the Library, never reaches a video site and keeps nothing but its models.
- **No login, never published.** The port stays on the network the two containers share. OpenStar's own guard decides who may start one ([ADR 0006](0006-one-guard-rule.md)).
- **One process per Song.** UltraSinger is started for each Song and ends with it, so the card's memory is free in between, a cancel is a kill, and a crash takes nothing else down. Loading the models costs some seconds per Song.
- **A made Song is an ordinary Song.** Its identity is its artist and title, since it has no USDB id, and it is refused when the Library has a Song by that name. Nothing marks it but `#CREATOR` and `#COMMENT`.
- **The Lines are OpenStar's.** UltraSinger ends a Line where a silence is longer than the average one, which left Lines of 100 characters in a trial. OpenStar splits by pauses, punctuation and length instead.

## Rejected alternatives

- **UltraSinger in OpenStar's image.** Ten times the size for everyone, and Python and CUDA in the image that must stay small and scanned.
- **A Docker-in-Docker or socket mount, so OpenStar starts the container itself.** That is root on the host for a karaoke app.
- **A rewrite in Rust on ONNX.** The models exist, but the tuning in UltraSinger is the value, and it moves on.
- **Letting UltraSinger fetch the video.** It would need a second yt-dlp to keep current, and it re-encodes what OpenStar already fetches the way it wants.

## Consequences

- Words can be wrong: Whisper hears "cold monkey" for "code monkey". Matching what it heard with published lyrics would fix most of it, and is not done yet.
- The image is not scanned by Trivy as a gate: its packages follow UltraSinger's lockfile, and the container is reached by OpenStar alone.
- The first Song needs the internet for the models, which are not pinned.
