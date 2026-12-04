//! Talking to USDB. [`UsdbClient`] is the only code that fetches from it
//! (login, pacing, backoff); everything else here is pure: parsers from
//! saved pages to data, and the rewrite of USDB's text into the `song.txt` a
//! Download writes.

mod client;
pub(crate) mod covers;
pub(crate) mod detail;
pub(crate) mod download;
mod html;
pub(crate) mod http;
mod list;
mod login;
pub(crate) mod mirror;
pub(crate) mod search;
mod song_txt;
mod text;
pub(crate) mod videos;
pub(crate) mod ytdlp_progress;

pub use client::{
    FIRST_BACKOFF, MAX_BACKOFF, MAX_TRIES, PACING, SystemTimer, UsdbClient, UsdbTimer,
    VirtualTimer, backoff_wait,
};
pub use detail::comment_links;
pub use download::DownloadJob;
pub use list::{SongListPage, SongListRow, parse_song_list, parse_song_list_total, read_song_list};
pub use login::{Profile, is_not_logged_in, parse_profile};
pub use song_txt::{UsdbCover, UsdbMedia, rewrite_song_txt};
pub use text::{UsdbPageError, VideoTags, parse_gettxt, video_tags};
