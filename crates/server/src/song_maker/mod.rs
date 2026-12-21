//! Making a Song from a video, for a song USDB has no text for: yt-dlp
//! fetches the video, the Song maker (UltraSinger in a container of its own,
//! `song-maker/` and docs/song-maker.md) listens to its sound and writes the
//! lyrics and Notes, and the result moves into the Library as a new Song.
//!
//! - `client` talks to the Song maker;
//! - `search` finds the videos a Song could be made from;
//! - `names` guesses the artist and title from a video's title;
//! - `text` writes the `song.txt` from what the Song maker answered;
//! - `job` is the background job, `http` the endpoints.

mod client;
pub(crate) mod http;
mod job;
mod names;
mod search;
mod text;

pub(crate) use client::SongMaker;
pub use job::MakeSongJob;
