# The guard rule

Every new HTTP endpoint, in every area, is classified by this one rule.

**The Admin PIN guards whatever changes the Library's files, deletes kept data, or takes the Stage.** Everything else is not guarded, whatever the browser.

## How the server applies it

- Mount every endpoint in `crates/server/src/endpoints.rs` with its `Access`: `NotGuarded`, `Guarded(Library::Writes)` or `Guarded(Library::Untouched)`. The guard comes from that classification, not from the handler. A test fails if a router is built or a route is mounted anywhere else in `crates/server/src`.
- A guarded endpoint without a live Unlock is refused with `401 {"code":"unlockRequired"}`. With one, the call resets the Unlock's idle time.
- A guarded endpoint that writes the Library (the songs folder) is refused with `409 {"code":"libraryReadOnly"}` while the Library is read-only, whatever the Unlock. That check comes before the Unlock check.
- The client never decides. The frontend shows the PIN pad when it gets `unlockRequired` and the read-only notice when it gets `libraryReadOnly`.
- The WebSocket carries no guarded action. `endpoints::ws_access` classifies every `ClientMessage`, and every arm must be `Access::NotGuarded`. A guarded action is an HTTP endpoint instead. When you add a `ClientMessage` variant, add a sample to `every_client_message` in `crates/server/tests/guard.rs`.
- The guard audit (#224) pins this whole document's list as one table, `V1_ACTIONS` in `crates/server/tests/guard.rs`: each action names its endpoints and WebSocket messages and the tests that check it for real. It fails when an action has no endpoint, when an endpoint is classified otherwise than the action, when a mounted endpoint or a `ClientMessage` belongs to no action, or when a cited test is gone. So a new endpoint or message needs a row (or a place in one) there and a line here. `web/src/guardAudit.test.ts` checks that no module reachable from the Remote's four tabs or the Stage's `S`, `Q` and `P` overlays calls a guarded endpoint or uses the guarded-action flow; its `GUARDED` list must equal the server's guarded endpoints.
- `crates/server/tests/guard.rs` walks every classified endpoint. Every guarded one must refuse without an Unlock and get past the guard with one. Every not-guarded one must answer without one. Every Library write must be refused while the Library is read-only. New endpoints join these tests automatically.

## Guarded actions (the complete v1 list)

| Action                                                                                                                  | Where                                        | Needs                      | Writes the Library |
| ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | -------------------------- | ------------------ |
| Starting a Download (the PIN is asked when the Download starts)                                                         | Admin area, Downloads; Stage, Download songs | Unlock                     | yes                |
| Making a Song from a video (the PIN is asked when it starts)                                                            | Admin area, Downloads; Stage, Download songs | Unlock                     | yes                |
| Saving a Timing edit in the desktop Timing editor                                                                       | Admin area, Songs                            | Unlock                     | yes                |
| Running "Fit to the singing" on a Phone, and accepting its proposal                                                     | Admin area, Songs                            | Unlock                     | yes                |
| Restore Original                                                                                                        | Admin area, Songs                            | Unlock                     | yes                |
| Changing a Song's video (a Video change)                                                                                | Admin area, Songs                            | Unlock                     | yes                |
| Changing only a Song's picture (a picture-only Video change)                                                            | Admin area, Songs                            | Unlock                     | yes                |
| Deleting a Song (to the 30-day trash); refused while it plays                                                           | Admin area, Songs                            | Unlock plus press and hold | yes                |
| Restoring a Song from the trash                                                                                         | Admin area, Songs                            | Unlock plus press and hold | yes                |
| Deleting a Profile (and its Score records); refused while that Profile sings                                            | Admin area, Profiles                         | Unlock plus press and hold | no                 |
| Forget a Mic bridge (removes its approval token and its Local mics, with their Mic delays and bleed levels)             | Stage, Mics screen                           | Unlock plus press and hold | no                 |
| Becoming the Stage: the first Stage on a fresh server, taking over by opening `/stage`, and "Make this the Stage again" | `/stage`                                     | PIN once per browser       | no                 |

The Stage shows the Admin area's Songs, Downloads and Profiles sections in place, in Backstage; every action above is guarded there in the same way.

Becoming the Stage is not an Unlock, and an Unlock does not make a browser the Stage. It needs Stage trust instead: `POST /api/stage/trust` checks the Admin PIN itself, through the same PIN check and wrong-guess wait as the Unlock, and remembers the browser by its own cookie. `GET /ws/stage`, which makes a browser the Stage, refuses one without Stage trust (`403 stagePinRequired`). Both are classified `NotGuarded` in `endpoints.rs`, because the guard there checks an Unlock, which these must not need. Their handlers do the check instead.

Deleting a Profile is `DELETE /api/profiles/{id}`, classified `Guarded(Library::Untouched)`: it deletes kept data (the Profile and its Score records) and writes no Library file. The press and hold is the Admin area's; the server needs only the Unlock.

Deleting a Song is `DELETE /api/songs/{id}`, classified `Guarded(Library::Writes)`: it moves the Song's folder out of the Library to `/appdata/trash/`, so a read-only Library refuses it. The press and hold is the Admin area's; the server needs only the Unlock.

Restoring a Song from the trash is `POST /api/library/trash/{id}/restore`, classified `Guarded(Library::Writes)`: it moves the folder back into the Library, so a read-only Library refuses it. The press and hold is the Admin area's; the server needs only the Unlock. Listing the trash (`GET /api/library/trash`) is not guarded. The 30-day purge deletes only folders in `/appdata/trash` and runs on its own, with no request.

Starting a Download is `POST /api/downloads`, classified `Guarded(Library::Writes)`: a read-only Library refuses it (`409 libraryReadOnly`) before the Unlock is checked.

Making a Song from a video is `POST /api/made-songs`, classified `Guarded(Library::Writes)`: once the Song maker has written its text, a new folder moves into the Library. Cancelling it is the not-guarded `POST /api/downloads/{id}/cancel`, as for a Download.

Changing a Song's video is `POST /api/songs/{id}/video`, classified `Guarded(Library::Writes)`: once yt-dlp has fetched the new video it replaces the Song's media file, or writes a new one beside the `.txt` and sets its media headers (keeping an Original). Cancelling it is the not-guarded `POST /api/downloads/{id}/cancel`, as for a Download.

Changing only a Song's picture is `POST /api/songs/{id}/picture`, classified `Guarded(Library::Writes)`: once yt-dlp has fetched the video and its sound is lined up with the Song's audio, it writes the video beside the `.txt` and sets `#VIDEO` and `#VIDEOGAP` (keeping an Original). Cancelling it is the same not-guarded cancel.

A Phone's Fit to the singing starts with `POST /api/songs/{id}/auto-fit`, classified `Guarded(Library::Writes)`: it is the Pitch track request behind the guard, refused at once while the Library is read-only because its Accept writes the Library. Accept is the guarded save `POST /api/songs/{id}/timing` with `autoFitFrom` (the Phone's id): it may change only `#GAP` and `#BPM`, and the Stage shows one `autoFitAccepted` toast for it. The desktop editor's own `POST /api/songs/{id}/pitch-track` stays not guarded.

`POST /api/unlock/heartbeat` is also classified guarded (`Library::Untouched`). It does nothing but needs a live Unlock, and it resets the idle time like a guarded action.

## Not guarded (no PIN, whatever the browser)

- opening the Admin area and looking at any section, and every read behind it (`GET /api/songs`, `/api/songs/{id}`, its media and High scores, `/api/library/trash`, `/api/profiles`, `/api/server-info`, `/healthz`);
- Rescan and the Library problems list;
- browsing and searching USDB (`GET /api/usdb/songs` and its filters' `GET /api/usdb/facets`, on the mirror alone), its covers (`GET /api/usdb/songs/{id}/cover`: a cover is fetched once into `/appdata/cache`, which is neither the Library nor kept data), and what yt-dlp reads about a video candidate (`GET /api/usdb/video-details`: a lookup that writes nothing);
- the USDB login status (`GET /api/usdb/status`);
- cancelling a waiting or running Download (`POST /api/downloads/{id}/cancel`): it stops yt-dlp and removes only that Download's temporary folder under `/appdata`, never a Library file or kept data;
- which USDB version of a text the Library holds (`GET /api/usdb/songs/{id}/version`), which reads only;
- the USDB mirror's status, the update the Downloads section asks for when it opens, and an update ("Check for new songs") or a full USDB refetch started by hand (`GET /api/usdb/mirror`, `POST /api/usdb/mirror/refresh`, `POST /api/usdb/mirror/update`, `POST /api/usdb/mirror/refetch`): the mirror is a copy of USDB's list, not kept data, so dropping songs USDB no longer has deletes nothing kept;
- whether the Song maker is set up and answers (`GET /api/song-maker`), and the videos a Song could be made from (`GET /api/videos`): a yt-dlp search that writes nothing;
- cancelling a Download, a Video change or making a Song (`POST /api/downloads/{id}/cancel`);
- opening the desktop Timing editor on a Song, computing its Pitch track (`POST /api/songs/{id}/pitch-track`, from a Phone too) and downloading it (`GET /api/songs/{id}/pitch-track`), and working in the editor up to saving;
- the Timing edit preview (`POST /api/songs/{id}/timing/preview`), which writes nothing; saving it (`POST /api/songs/{id}/timing`) and Restore Original (`POST /api/songs/{id}/restore-original`) are guarded and write the Library;
- the videos a Song in the Library could take instead (`GET /api/songs/{id}/videos`): it reads USDB and runs yt-dlp lookups, writing nothing;
- which Songs have an Original to restore (`GET /api/library/originals`);
- Undo of a Phone's fit proposal, which writes nothing;
- creating and editing Profiles;
- looking at a Profile's stats (`GET /api/profiles/{id}/stats`), on the Phone, the Stage or in the Admin area: it only reads Score records;
- checking a Join code and joining the Party (Join code plus identity), and a Phone's silent rejoin with its Phone id;
- removing a Party member (press and hold) and Leave party;
- New party (press and hold only);
- every Queue, Line-up and playback action, including the Stage's Sing now, Restart, Skip and End (press and hold) and Skip intro and Skip break (plain taps);
- Calibrate mics and "Calibrate this mic now";
- Check A/V sync, and reading and setting a browser's own A/V offset at its output (`GET /api/av-offset`, `PUT /api/av-offset`);
- setting the OpenStar volume, from the Stage or a Remote, a step (`stepVolume`) or a value (`setVolume`, Options › Sound's Reset);
- reading and setting the Stage options in Backstage › Options (`GET /api/stage-options`, `PUT /api/stage-options`), and from a Phone's Stage tab (the WebSocket's `setStageOptions`): they change how the Stage plays and looks, never a Library file, and delete no kept data;
- hiding the join card;
- on the Mics screen: switching Local mics on and off, renaming a Local mic, Find it, and setting a Mic threshold;
- a Phone's Mic threshold set by hand, from that Phone's own meter or from its Line-up seat on the Stage;
- a Phone's Mic delay set by hand, from that Phone's Check my mic or from the Mics screen on the Stage;
- Add a Mic bridge, the `/bridge` page and its download;
- approving a new Mic bridge on the Stage's Mics screen (the Stage browser is already trusted through the PIN);
- Switch to Pro Audio for a Mic bridge's interface, on the Mics screen or in the bridge window (it changes a sound card's profile on the bridge's computer, no Library file and no kept data);
- Lock, the Unlock status and the PIN attempt itself;
- the job list (`GET /api/jobs`) and the job updates on the WebSocket;
- what Mics, the Stage and Mic bridges report over the WebSocket (Pitch readings, clock sync, the steps that set up a Phone's Direct link, a Phone's mic diagnostics and the Stage's answer, levels, input delays, which Local mics are present, capture or are silent, the Song position and Line scores): none changes the Library or deletes kept data;
- storing a round's outcome and its Score records (`POST /api/rounds`), which adds kept data and deletes none.

The test-only routes `POST /api/test/jobs` and `POST /api/test/jobs/{id}/cancel` (mounted only by `Server::with_test_routes`) are not guarded: a test job runs a harmless child process and touches nothing kept. The test-only route `POST /api/test/songs/{id}/pitch-track?timeoutMs=` is the Pitch track request with a short timeout, so it is not guarded either. The test-only route `POST /api/test/library/new-song` publishes a new Song folder the way a Download does, so it is `Guarded(Library::Writes)`.

Source: the "What the Admin PIN guards" section of the area spec #45, decided in #34 and #37.
