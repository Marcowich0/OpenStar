# The Song maker

USDB doesn't have a text for every song. For the ones it lacks, OpenStar can make a Song
from a music video: it separates the voice from the music, writes down the words, and works
out the pitch and timing of every Note. That work is done by
[UltraSinger](https://github.com/rakuri255/UltraSinger) in a second, optional container, the
**Song maker**. Without it everything else in OpenStar works as before.

## Using it

1. Open **Download songs** (Backstage on the Stage, or Downloads in the Admin area) and type
   the artist and title.
2. Under the search box, press **Find videos**. You can also paste a link into the search box.
3. Pick the video. Choose one where the song is **sung**: a karaoke or instrumental version has
   no voice to listen to, and is marked "No singing".
4. Check the artist and title, and press **Make the Song**. The Admin PIN is asked for once.

**Activity**, at the top of the page, shows how far it is. When it's done, the Song is in the
Library and **Add to Queue** is beside it there.

Expect a good start, not a perfect Song: some words will be misheard and some Notes will be off,
most often in fast, dense or heavily processed singing. Fix the timing in the Timing editor. The
lyrics are in the Song's `song.txt`, which any UltraStar editor can change.

- **The language** is detected from the singing. If it guesses wrong, make the Song again with the
  language chosen by hand (delete the wrong one first).
- **Videos up to 15 minutes** can be used.
- One Song is made at a time; the others wait.

## Setting it up

Add [`compose.song-maker.yaml`](../compose.song-maker.yaml) to the compose file you already use:

```sh
docker compose -f compose.yaml -f compose.song-maker.yaml up -d
```

It starts the container and sets `OPENSTAR_SONG_MAKER_URL` for OpenStar.

**Never publish its port.** It has no login: anyone who can reach it can keep your graphics card
busy. OpenStar reaches it over the network the two containers share.

### What it needs

|               | With an Nvidia card                                                                     | Without                                         |
| ------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Time per Song | not measured yet; expect around a minute                                                | 2 to 3 minutes on a 20-core VM, longer on fewer |
| Memory        | 8 GB or more on the card                                                                | about 6 GB of RAM while it works                |
| Disk          | about 9 GB for the image and 4 GB for the models                                        | the same                                        |
| Also          | the Nvidia driver and the NVIDIA Container Toolkit; on Unraid, the Nvidia Driver plugin | remove the `deploy:` part of the compose file   |

The first Song takes longer: the AI models are downloaded then, and kept in the `/models` volume.
The container needs the internet for that. Between Songs it holds no memory on the card, so it
shares one with Plex, Jellyfin or Ollama; while it works, they compete.

### Settings

All optional, on the `song-maker` service:

| Variable                   | Default               | What it does                                                                                    |
| -------------------------- | --------------------- | ----------------------------------------------------------------------------------------------- |
| `SONG_MAKER_MODEL`         | `large-v2`            | The Whisper model that writes the words. `medium` or `small` need less memory and mishear more. |
| `SONG_MAKER_BATCH_SIZE`    | `16`                  | How much Whisper reads at once. Lower it (`8`, `4`) when the card runs out of memory.           |
| `SONG_MAKER_COMPUTE_TYPE`  | chosen by UltraSinger | `int8` needs less memory on a card and is a little less exact.                                  |
| `SONG_MAKER_LIMIT_SECONDS` | `5400`                | A Song that takes longer is given up.                                                           |
| `SONG_MAKER_PORT`          | `8081`                | The port it listens on. Change `OPENSTAR_SONG_MAKER_URL` with it.                               |

## When something goes wrong

- **"The Song maker doesn't answer"**: is the container running, and on the same network as
  OpenStar? `docker compose logs song-maker` should say that it listens, and whether it uses
  `cuda` (the card) or `cpu`.
- **It says `cpu` though there is a card**: the container doesn't see it. Check the `deploy:` part
  and the NVIDIA Container Toolkit.
- **"ran out of memory"**: something else fills the card. Try again later, or set
  `SONG_MAKER_BATCH_SIZE` to `4`.
- **"No singing was found"**: pick another video of the song.
- Anything else: its log holds UltraSinger's whole output.

## How it works

OpenStar does everything but the listening. Its server fetches the video with yt-dlp as for a
Download, takes the sound out with ffmpeg (as FLAC, so no codec delay moves the Notes), and sends
it to the Song maker, which answers with an UltraStar text. OpenStar writes its own headers over
the Notes and lays them out in Lines anew (`crates/server/src/song_maker/text.rs`), adds a cover
cut from the video's thumbnail, and moves the folder into the Library.

The container is `song-maker/`: UltraSinger at a pinned commit with the packages of its own
lockfile, and `server.py`, whose first lines describe the two endpoints. `just song-maker-image`
builds it, `just song-maker-check` tests `server.py` without UltraSinger. Why it is a container of
its own: [ADR 0012](adr/0012-song-maker-in-its-own-container.md).

The `song-maker` workflow builds `ghcr.io/marcowich0/openstar-song-maker` when `song-maker/`
changes, and publishes it from `main` as `:latest` and `:sha-<short>`. It has no release versions:
the protocol between the two is small and any OpenStar works with the newest one. The package is
created private on its first push; make it public once, as for
[OpenStar's own image](docker-image.md#publishing).

UltraSinger is MIT licensed. A made Song names it in `#CREATOR`.
