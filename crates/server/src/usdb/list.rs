//! The song list page (`POST ?link=list`).

use std::sync::LazyLock;

use regex::Regex;

use super::html::cell_text;

/// One row of USDB's song list: the fields the mirror keeps.
#[derive(Debug, Clone, PartialEq)]
pub struct SongListRow {
    /// The USDB id.
    pub id: u32,
    pub artist: String,
    pub title: String,
    /// Empty when USDB has none.
    pub genre: String,
    /// `None` when USDB's year is not a four-digit number.
    pub year: Option<u16>,
    /// Empty when USDB has none.
    pub edition: String,
    /// Whether the text has Golden Notes.
    pub golden: bool,
    /// As USDB lists it, for example `English, German`.
    pub language: String,
    pub creator: String,
    /// Stars, 0 to 5 in steps of 0.5.
    pub rating: f32,
    pub views: u32,
    /// USDB's last change of the song, in Unix seconds.
    pub last_change: i64,
}

/// The start of one row: `data-songid` and `data-lastchange` on the `<tr>`,
/// as usdb_syncer (`bohning/usdb_syncer` @ `1a4b048`, `SONG_LIST_ROW_REGEX`)
/// reads it. The row runs to the next `</tr>`.
static ROW_START: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"<tr class="list_tr\d"\s+data-songid="(?P<id>\d+)"\s+"#,
        r#"data-lastchange="(?P<lastchange>\d+)"[^>]*>"#,
    ))
    .expect("valid regex")
});

/// One cell. USDB's cells never nest, so a cell ends at the first `</td>`.
static CELL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)<td[^>]*>(?P<text>.*?)</td>").expect("valid regex"));

/// The cells of a row in the detailed list (`details=1`): the sample, the
/// cover, then one per field (and the download link after them).
const CELLS: usize = 12;

/// One song list page as read: its rows, and how many rows it listed.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct SongListPage {
    /// The rows that have USDB's shape, in page order.
    pub rows: Vec<SongListRow>,
    /// Every row the page lists (each `<tr>` with a `data-songid`), read
    /// or not: a full page lists as many as was asked for, so paging goes
    /// on by this count even when a row cannot be read.
    pub listed: usize,
}

/// Reads a song list page. Each row is read on its own, up to its `</tr>`:
/// a row whose cells do not have the detailed list's shape (for example a
/// list asked for without `details=1`, which leaves out genre, year and
/// creator) is counted in `listed` and skipped, never read together with
/// the row after it.
pub fn read_song_list(html: &str) -> SongListPage {
    let starts: Vec<_> = ROW_START.captures_iter(html).collect();
    let mut page = SongListPage {
        rows: Vec::with_capacity(starts.len()),
        listed: starts.len(),
    };
    for start in starts {
        let whole = start.get(0).expect("the whole match");
        let rest = &html[whole.end()..];
        let body = rest.find("</tr>").map_or(rest, |end| &rest[..end]);
        if let Some(row) = read_row(&start, body) {
            page.rows.push(row);
        }
    }
    page
}

/// Every row of a song list page that has USDB's shape, in page order; a
/// page with no rows gives an empty list.
pub fn parse_song_list(html: &str) -> Vec<SongListRow> {
    read_song_list(html).rows
}

fn read_row(start: &regex::Captures<'_>, body: &str) -> Option<SongListRow> {
    let cells: Vec<&str> = CELL
        .captures_iter(body)
        .map(|cell| cell.name("text").map_or("", |text| text.as_str()))
        .collect();
    if cells.len() < CELLS {
        return None;
    }
    let field = |index: usize| cell_text(cells[index]);
    let year = field(5);
    Some(SongListRow {
        id: start["id"].parse().ok()?,
        artist: field(2),
        title: field(3),
        genre: field(4),
        year: (year.len() == 4).then(|| year.parse().ok()).flatten(),
        edition: field(6),
        golden: is_yes(&field(7)),
        language: field(8),
        creator: field(9),
        rating: stars(cells[10]),
        views: field(11).parse().unwrap_or(0),
        last_change: start["lastchange"].parse().ok()?,
    })
}

/// The "There are N results" line above the list.
static TOTAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"There are\s+(\d+)\s+results").expect("valid regex"));

/// How many songs the whole list has, as the page's "There are N results"
/// line says; `None` when the page has no such line.
pub fn parse_song_list_total(html: &str) -> Option<u32> {
    TOTAL.captures(html)?[1].parse().ok()
}

/// "Yes" in each language USDB's pages come in.
fn is_yes(text: &str) -> bool {
    matches!(text, "Yes" | "Ja" | "Oui")
}

/// A full star is `images/star.png`, a half star `images/half_star.png`
/// and an empty one `images/star2.png`.
fn stars(cell: &str) -> f32 {
    let full = cell.matches("/star.png").count();
    let half = cell.matches("/half_star.png").count();
    #[expect(clippy::cast_precision_loss, reason = "at most 5 stars")]
    let rating = full as f32 + 0.5 * half as f32;
    rating
}
