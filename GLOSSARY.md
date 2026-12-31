# OpenStar

A self-hosted karaoke game played in one room: one shared screen, singers on local microphones or their phones, songs from an UltraStar library.

## Language

### People

**Player**:
Someone singing in the current song, either as a Profile or as a Guest.
_Avoid_: User, singer, participant

**Profile**:
A returning person's persistent identity: a unique name, an avatar and a favourite colour, with no password. Anyone in the room may pick or edit any Profile. High scores belong to it.
_Avoid_: Account, user, login

**Guest**:
A person known only by a name, an avatar and a colour chosen for the current Party. A Guest has no Profile and never becomes one. A Guest's Score records are kept but never count as High scores.
_Avoid_: Anonymous, temporary user

### Devices

**Stage**:
The one shared screen in the room that shows the song, the lyrics and every Player's notes.
_Avoid_: Host, main screen, TV, client

**Phone**:
A personal device that has joined the current Party as a Profile or a Guest. It is always a Remote, and is a Player's microphone while it is in the Line-up.
_Avoid_: Mobile client, controller

**Remote**:
The role of a Phone when it browses the Library, changes the Queue or controls the Stage.
_Avoid_: Controller, companion

**Stage options**:
The choices kept for the Stage that change how a Party plays, looks and sounds, in the groups Players (the starting Difficulty), Look (the theme every screen follows, the lane frosting), Sing screen (Line ratings, Effects, the Song video, skipping long Intros, the lyric size, showing the next Line) and Sound (the UI sounds level, the preview volume, the countdown after a pause). They are set in the Stage's Backstage › Options, or from a Phone's Stage tab, which opens the same list and names who changed what, with no Admin PIN. Each has a default that is how the Stage behaves without it. The OpenStar volume shows in the Sound group but is not a Stage option: it is kept per Stage output.
_Avoid_: Settings, preferences, config

**Admin PIN**:
The one secret number that guards whatever changes the Library's files, deletes kept data, or makes a browser the Stage. It is set by the owner when OpenStar starts, and is not a Join code.
_Avoid_: Password, admin login, passcode

**Admin area**:
The screens for Songs (with the Library problems and the trash under its filter), Downloads and Profiles, reachable from a laptop or a Phone. Anyone may look; the guarded actions in it need the Admin PIN. The Stage shows the same sections itself, in Backstage. The one thing the Stage opens the Admin area for is a Song's Timing editor, a desktop page: from Backstage's Songs and from Fix the timing on the pause menu and the results screen, in its own tab, and the Admin area then leads back with Back to the Stage.

**Backstage**:
The Stage's one place for everything that is not singing, opened from the Backstage pill on the song browser and the Line-up. A rail on the left switches its sections: Overview (one tile a section, saying what state it is in), Songs (a Song's timing, video, picture, Restore Original and Delete in one panel; the song browser's Fix opens it on the selected Song), Download songs, Sound check (the Mics screen, with Calibrate mics and Check A/V sync as its steps), Profiles and Options. It lies over the Stage as an overlay, so the Party carries on; its guarded actions still ask for the Admin PIN.
_Avoid_: Menu, Setup, Settings
_Avoid_: Settings, admin panel, back office

**Unlock**:
A browser's permission to do guarded actions without entering the Admin PIN again. It ends after a while without use, or when locked by hand. Being the Stage is not an Unlock.
_Avoid_: Admin session, login, admin mode

**Stage trust**:
A browser being remembered as one that entered the Admin PIN to become the Stage, so it can become the Stage again with no PIN. It lasts until the Admin PIN changes. It is not an Unlock, and an Unlock is not Stage trust.
_Avoid_: Stage login, Stage session, trusted device

**Local mic**:
One input channel of a microphone or audio interface wired to a computer in the room, read either by the Stage itself or by a Mic bridge, and switched on as a Mic in the Stage's Mics setup. Each channel is its own Local mic, with its own name and Mic delay.
_Avoid_: Wired mic, channel, input

**Mic bridge**:
A small OpenStar app on a computer in the room that reads the Local mics wired to it and sends their Pitch readings to the Stage, as a Phone does. It works only while its window is open, and the Stage approves it once.
_Avoid_: Companion app, helper, agent, daemon

**Mic**:
A source of Pitch readings assigned to one Player: either a Local mic or a Phone.
_Avoid_: Input, audio source, device

**Pitch reading**:
One measurement of what a Mic heard at one moment: the pitch, how clearly it was a sung tone, and how loud.
_Avoid_: Sample, frame, pitch event

**Direct link**:
A Phone's own connection to the Stage that carries its Pitch readings past the server while it works; whenever it does not, they go through the server as before.
_Avoid_: P2P, peer connection, RTC, data channel (the code's WebRTC part)

**Bleed**:
The Song's own sound reaching a Mic from the speakers, which must never score as singing.
_Avoid_: Echo, feedback, crosstalk

**Mic threshold**:
The loudness a Mic's Pitch reading must reach to count as singing, so that Bleed never scores. Each Mic has its own, set by Calibration or by hand (a Local mic's on the Stage, a Phone's on the Stage or on that Phone), and it stays the same for the whole of a Song.
_Avoid_: Loudness gate, noise gate, sensitivity

**Mic delay**:
How long after the Stage plays a sound a Mic's Pitch readings show it. Each Mic has its own, which depends on the Stage's sound output too: measured by Calibration, or for a Phone set by hand on the Stage or on that Phone.
_Avoid_: Latency, lag, offset

**Calibration**:
A run of tones the Stage plays while the Mics chosen for it listen at once, measuring each one's Mic delay. Someone starts it by hand; it is never part of a Song.
_Avoid_: Beep test, sync, timing check

**A/V offset**:
How much later the room hears a device's sound than its screen shows it, set by eye and ear for each sound output. It shifts what is drawn against Song time, never the Score.
_Avoid_: Video offset (that is a Song's video gap), latency, lag, audio delay

### Songs

**Library**:
The folder of UltraStar songs OpenStar reads from and writes to. It stays usable by other UltraStar programs.
_Avoid_: Collection, catalogue, song database

**Song**:
One entry in the Library: an UltraStar text file plus its audio and optional video, cover and background.
_Avoid_: Track, title

**Original**:
A Song's text file as it was before OpenStar first changed it, kept beside the Song so it can be restored.
_Avoid_: Backup, orig, source file

**Library problem**:
A file in the Library that was rejected as unplayable, is missing something it names, or duplicates another Song, shown to the admin with its reason.
_Avoid_: Error, broken song, scan failure

**USDB**:
The online database of UltraStar text files that Downloads come from. It offers texts only; the audio and video come from video sites.
_Avoid_: Song source, catalogue, store

**Download**:
Bringing one song from USDB into the Library as a new Song: its text, cover and the media the text was timed to, with no choice of video: its `#VIDEO` tag's `a=` audio, played with its `v=` video as a muted picture at `#VIDEOGAP` when it has both; else its `v=` video; else the comment link or search hit whose length fits the text best.
_Avoid_: Import, fetch, sync

**Video change**:
Fetching another video for a Song already in the Library, which then takes its audio and video from it (or its audio from one link and its picture from another). A picture-only Video change keeps the Song's audio and only shows another video, lined up with the audio by its sound. The Song's timing is left as it was.
_Avoid_: Re-download, replace media

**Made Song**:
A Song OpenStar made from a video instead of a USDB text: the Song maker listens to the singing and writes the lyrics and Notes. Some words and Notes may be wrong. In the Library it is a Song like any other.
_Avoid_: Generated song, AI song, transcription

**Song maker**:
The optional second container that makes the text of a made Song from a video's sound, with UltraSinger.
_Avoid_: Generator, transcriber, AI service

**Voice**:
One sung part of a Song. A normal Song has one Voice; a duet has two.
_Avoid_: Track, part, P1/P2

**Line**:
One row of lyrics in a Voice and the Notes sung on it.
_Avoid_: Sentence, phrase, lyric line

**Beat**:
One step of a Song's time grid. Notes start on a Beat and last a whole number of Beats, and each Beat is judged once per Player.
_Avoid_: Tick, frame, step

**Note**:
One syllable to be sung in a Voice, with a start, a length and a pitch. It is Normal, Golden, Rap or Freestyle.
_Avoid_: Syllable, event

**Golden note**:
A Note worth twice a Normal note.
_Avoid_: Star note, bonus note

**Rap note**:
A Note hit by any voice, whatever its pitch. It can also be golden.
_Avoid_: Spoken note

**Freestyle note**:
A Note shown with its lyric but never scored.
_Avoid_: Free note, unscored note

**Song time**:
How far a Song's audio has played, in seconds from its start. Notes, lyrics and every Pitch reading are placed against it.
_Avoid_: Playback position, media time, timestamp

**Intro**:
The start of a Song before the first Note its Line-up sings, when it lasts at least 10 seconds from `#START`. Skip intro jumps over it to 3 seconds before that Note; nothing is sung there, so the Score is untouched.
_Avoid_: Lead-in, prelude, skip (Skip ends the whole Song)

**Break**:
A stretch between two Notes its Line-up sings where nothing is sung for at least 10 seconds, such as an instrumental part. Skip break is offered from 2 seconds after the Note before it ends (once that Note is scored) and jumps to 3 seconds before the next Note; nothing is sung there, so the Score is untouched.
_Avoid_: Gap (`#GAP` is the first Beat's time), pause (Pause freezes the Song), interlude

**Queue**:
The ordered list of Requests waiting to be sung on the Stage.
_Avoid_: Playlist, setlist

**Request**:
One entry in the Queue: a Song plus the Players asked to sing it. A Request that names no Players seats everyone who can get a Mic when it reaches the head, up to the Line-up's seats.
_Avoid_: Queue item, booking, slot

**Sing now**:
The song browser's way to sing a Song at once: its Request goes to the front of the Queue as the head, ahead of the one waiting, and its Line-up opens. Only the Stage has it; its other action, + Queue, adds the Request at the end and stays on the song browser.
_Avoid_: Play now, Quick play

### Play

**Difficulty**:
One of Easy, Medium or Hard, chosen per Player before a Song. It sets how far off pitch still counts as a hit, and nothing else.
_Avoid_: Level, mode

**Score**:
A Player's points for one Voice of one Song, from 0 to 10000: Note points plus the Line bonus.
_Avoid_: Points, result

**Judged point**:
For one Player, the Song time up to which every Pitch reading has arrived, kept a steady distance behind the music. Every Beat that ended before it is scored once and drawn exactly as scored; the pitch line is drawn up to it, and the head ball rides it.
_Avoid_: Watermark, cursor, scoring horizon

**Line bonus**:
The part of a Score earned by how completely each Line was sung, worth up to 1000 in all.
_Avoid_: Sentence bonus, phrase bonus

**Line rating**:
The verdict on one Line, from 0 to 8, shown when the Line ends.
_Avoid_: Line score, popup

**Rank title**:
The name given to a Score on the results screen, one per band of points.
_Avoid_: Rating, grade, badge

**Finished**:
Said of a Score when the Song played past the last scored Note of the Player's Voice. Only a finished Score can be a high score.
_Avoid_: Complete, full play

**Party**:
One evening's run of the Stage, from pressing "New party" to the next one. The Queue and the joined Phones belong to it.
_Avoid_: Session, room, game

**Join code**:
The short code that lets a Phone join the current Party; a new Party gets a new one.
_Avoid_: Room code, PIN, session code

**Party member**:
A Profile or Guest that has entered the current Party, by joining on a Phone or by being seated on a Local mic. A Party holds at most twelve, one per Party colour.
_Avoid_: User, participant, attendee

**Party colour**:
One of twelve named colours in a fixed order, held by a Party member from entering the Party until they leave it or the Party ends, and held by no other Party member. A Profile gets its favourite colour when that is free, otherwise the first free one in that order.
_Avoid_: Player colour, team colour, slot colour

**Line-up**:
The Players set for the next Song, each with a mic, a Voice and a Difficulty.
_Avoid_: Roster, slots, team

**Round**:
One Song sung by one Line-up, from Start to its results screen. Every Score record belongs to one round.
_Avoid_: Game, play, turn

**Score record**:
What one Player scored singing one Voice of one Song at one Difficulty, kept for every Song that reaches the results screen, including Songs ended early.
_Avoid_: Score, result, play

**High score**:
A Profile's best finished Score record for one Song, Voice and Difficulty. Guests, unfinished Songs and modes other than a normal full Song never count.
_Avoid_: Record, best, leaderboard entry

**Profile stats**:
What a Profile has sung, worked out by the server from its Score records: Songs sung, rounds, best Scores per Difficulty, High scores held, most-sung Songs, and when it first and last sang. Guests have none.
_Avoid_: Statistics, history, summary

**Profile page**:
One Profile and its Profile stats, the same page on the Phone, in the Stage's People overlay and in Admin › Profiles.
_Avoid_: Stats page, player card

**Timing edit**:
A correction to when a Song's notes fall against its audio, saved back into the Library.
_Avoid_: Sync fix, alignment

**Pitch track**:
The pitch OpenStar hears in a Song's own audio, moment by moment, used only to fix the Song's timing. It is never a Mic's Pitch reading and is never scored.
_Avoid_: Vocal track, melody, reference pitch

**Auto-fit**:
A Timing edit proposed by matching a Song's Notes to its Pitch track. It runs only when someone chooses to fix a Song.
_Avoid_: Auto-sync, auto-align
