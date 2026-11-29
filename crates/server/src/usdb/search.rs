//! Searching the USDB mirror (`GET /api/usdb/songs`) and counting what its
//! filters offer (`GET /api/usdb/facets`). Both read SQLite only, so a
//! search never costs USDB a request, and both see whatever is mirrored so
//! far while the mirror fills.
//!
//! Matching is the Library search's (`library::search`): every word of the
//! search must appear in the searched field (the artist, the title, the
//! edition, or any of them), both sides folded with `identity::normalise`.
//! The mirror stores each row's folded artist, title and edition
//! (`artist_key`, `title_key`, `edition_key`) and its languages and genres
//! folded and split on commas (`language_keys`, `genre_keys`, as
//! `,english,german,`), so every match runs in SQL over tens of thousands of
//! rows.

use std::collections::HashMap;

use openstar_protocol::library::SongIdentity;
use openstar_protocol::usdb::{
    USDB_SEARCH_LIMIT, UsdbDecadeFacet, UsdbFacet, UsdbFacets, UsdbSearchField, UsdbSearchQuery,
    UsdbSearchResults, UsdbSong, UsdbSort,
};
use rusqlite::types::Value;
use rusqlite::{Connection, params, params_from_iter};

use crate::library::{normalise, tile_colour};

/// The most values a facet lists: the rest are rare spellings.
const FACET_LIMIT: usize = 100;

/// A comma-separated USDB list (`English, German`) folded and split for
/// matching in SQL: `,english,german,`. Empty parts are left out.
pub(crate) fn keys(list: &str) -> String {
    let parts: Vec<String> = parts(list).map(normalise).collect();
    format!(",{},", parts.join(","))
}

/// The parts of a comma-separated USDB list, trimmed, empty ones left out.
fn parts(list: &str) -> impl Iterator<Item = &str> {
    list.split(',')
        .map(str::trim)
        .filter(|part| !part.is_empty())
}

/// A filter the facets count without (each facet ignores its own).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Facet {
    Language,
    Genre,
    Decade,
}

/// A `WHERE` condition and its parameters.
struct Condition {
    sql: String,
    params: Vec<Value>,
}

impl Condition {
    fn new() -> Self {
        Self {
            sql: "1".to_owned(),
            params: Vec::new(),
        }
    }

    /// The next parameter's placeholder, `?N`, for `value`.
    fn param(&mut self, value: impl Into<Value>) -> String {
        self.params.push(value.into());
        format!("?{}", self.params.len())
    }

    fn and(&mut self, clause: &str) {
        self.sql.push_str(" AND ");
        self.sql.push_str(clause);
    }
}

/// The condition `query` sets, without the filter `without` (for its own
/// facet).
fn condition(query: &UsdbSearchQuery, without: Option<Facet>) -> Condition {
    let mut condition = Condition::new();
    let words = query.search.as_deref().map(normalise).unwrap_or_default();
    for word in words.split(' ').filter(|word| !word.is_empty()) {
        let at = condition.param(word.to_owned());
        let clause = match query.field.unwrap_or_default() {
            UsdbSearchField::All => format!(
                "(instr(artist_key, {at}) > 0 OR instr(title_key, {at}) > 0 \
                 OR instr(edition_key, {at}) > 0)"
            ),
            UsdbSearchField::Artist => format!("instr(artist_key, {at}) > 0"),
            UsdbSearchField::Title => format!("instr(title_key, {at}) > 0"),
            UsdbSearchField::Edition => format!("instr(edition_key, {at}) > 0"),
        };
        condition.and(&clause);
    }
    let one_of = |list: &Option<String>| {
        list.as_deref()
            .map(normalise)
            .filter(|key| !key.is_empty())
            .map(|key| format!(",{key},"))
    };
    if without != Some(Facet::Language)
        && let Some(key) = one_of(&query.language)
    {
        let at = condition.param(key);
        condition.and(&format!("instr(language_keys, {at}) > 0"));
    }
    if without != Some(Facet::Genre)
        && let Some(key) = one_of(&query.genre)
    {
        let at = condition.param(key);
        condition.and(&format!("instr(genre_keys, {at}) > 0"));
    }
    if without != Some(Facet::Decade)
        && let Some(decade) = query.decade
    {
        let at = condition.param(i64::from(decade));
        condition.and(&format!("year >= {at} AND year < {at} + 10"));
    }
    if query.golden == Some(true) {
        condition.and("golden = 1");
    }
    if query.not_in_library == Some(true) {
        condition.and(&format!("NOT {IN_LIBRARY}"));
    }
    condition
}

/// Whether a playable Library Song has the row's USDB id (a Song's
/// identity is its USDB id whenever it has one).
const IN_LIBRARY: &str = "EXISTS (SELECT 1 FROM library_files f
    WHERE f.usdb_id = usdb_songs.usdb_id AND f.playable)";

fn order(sort: UsdbSort) -> &'static str {
    match sort {
        UsdbSort::Rating => "rating DESC, views DESC, usdb_id",
        UsdbSort::Views => "views DESC, rating DESC, usdb_id",
        UsdbSort::Newest => "last_change DESC, usdb_id DESC",
        UsdbSort::Artist => "artist_key, title_key, usdb_id",
        UsdbSort::Title => "title_key, artist_key, usdb_id",
        UsdbSort::Year => "year IS NULL, year DESC, views DESC, usdb_id",
    }
}

/// The songs matching `query`, at most [`USDB_SEARCH_LIMIT`] from its
/// offset, and how many matched.
pub(crate) fn search(
    conn: &mut Connection,
    query: &UsdbSearchQuery,
) -> rusqlite::Result<UsdbSearchResults> {
    fold_unfolded(conn)?;
    let mut condition = condition(query, None);
    let total: u32 = conn.query_row(
        &format!("SELECT COUNT(*) FROM usdb_songs WHERE {}", condition.sql),
        params_from_iter(&condition.params),
        |row| row.get(0),
    )?;
    let offset = query.offset.unwrap_or(0);
    let at = condition.param(i64::from(offset));
    let mut select = conn.prepare(&format!(
        "SELECT usdb_id, artist, title, genre, year, edition, golden, language, creator,
             rating, views, {IN_LIBRARY}
         FROM usdb_songs WHERE {} ORDER BY {} LIMIT {USDB_SEARCH_LIMIT} OFFSET {at}",
        condition.sql,
        order(query.sort.unwrap_or_default()),
    ))?;
    let songs = select
        .query_map(params_from_iter(&condition.params), |row| {
            let usdb_id: u32 = row.get(0)?;
            let identity = SongIdentity::Usdb { usdb_id };
            Ok(UsdbSong {
                usdb_id,
                artist: row.get(1)?,
                title: row.get(2)?,
                genre: row.get(3)?,
                year: row.get(4)?,
                edition: row.get(5)?,
                golden: row.get(6)?,
                language: row.get(7)?,
                creator: row.get(8)?,
                #[expect(clippy::cast_possible_truncation, reason = "0 to 5 in halves")]
                rating: row.get::<_, f64>(9)? as f32,
                views: row.get(10)?,
                in_library: row.get(11)?,
                cover: format!("/api/usdb/songs/{usdb_id}/cover"),
                tile_colour: tile_colour(&identity),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(UsdbSearchResults {
        songs,
        total,
        offset,
    })
}

/// What the filters offer among the songs `query` matches: each facet with
/// every other filter applied, but not its own.
pub(crate) fn facets(
    conn: &mut Connection,
    query: &UsdbSearchQuery,
) -> rusqlite::Result<UsdbFacets> {
    fold_unfolded(conn)?;
    let languages = list_facet(conn, query, Facet::Language, "language")?;
    let genres = list_facet(conn, query, Facet::Genre, "genre")?;
    let condition = condition(query, Some(Facet::Decade));
    let decades = conn
        .prepare(&format!(
            "SELECT (year / 10) * 10 AS decade, COUNT(*) FROM usdb_songs
             WHERE {} AND year IS NOT NULL GROUP BY decade ORDER BY decade DESC",
            condition.sql
        ))?
        .query_map(params_from_iter(&condition.params), |row| {
            Ok(UsdbDecadeFacet {
                decade: row.get(0)?,
                count: row.get(1)?,
            })
        })?
        .collect::<rusqlite::Result<_>>()?;
    Ok(UsdbFacets {
        languages,
        genres,
        decades,
    })
}

/// A facet of a comma-separated column (`language` or `genre`): each part
/// counted once per song, under the spelling most songs use.
fn list_facet(
    conn: &Connection,
    query: &UsdbSearchQuery,
    facet: Facet,
    column: &str,
) -> rusqlite::Result<Vec<UsdbFacet>> {
    let condition = condition(query, Some(facet));
    let mut select = conn.prepare(&format!(
        "SELECT {column}, COUNT(*) FROM usdb_songs WHERE {} GROUP BY {column}",
        condition.sql
    ))?;
    let groups = select
        .query_map(params_from_iter(&condition.params), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u32>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // Per folded key: the songs in all, and each spelling's songs.
    let mut counted: HashMap<String, (u32, HashMap<String, u32>)> = HashMap::new();
    for (list, count) in &groups {
        let mut seen = Vec::new();
        for part in parts(list) {
            let key = normalise(part);
            if seen.contains(&key) {
                continue;
            }
            let entry = counted.entry(key.clone()).or_default();
            entry.0 += count;
            *entry.1.entry(part.to_owned()).or_default() += count;
            seen.push(key);
        }
    }
    let mut facets: Vec<UsdbFacet> = counted
        .into_values()
        .map(|(count, spellings)| {
            let name = spellings
                .into_iter()
                .max_by(|(a, a_count), (b, b_count)| a_count.cmp(b_count).then(b.cmp(a)))
                .map(|(name, _)| name)
                .unwrap_or_default();
            UsdbFacet { name, count }
        })
        .collect();
    facets.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    facets.truncate(FACET_LIMIT);
    Ok(facets)
}

/// Folds the keys of rows stored without them (rows a test stores by
/// hand; the mirror folds every row it stores). A no-op once every row is
/// folded.
fn fold_unfolded(conn: &mut Connection) -> rusqlite::Result<()> {
    type Unfolded = (u32, String, String, String, String, String);
    let unfolded: Vec<Unfolded> = conn
        .prepare_cached(
            "SELECT usdb_id, artist, title, edition, language, genre FROM usdb_songs
             WHERE artist_key IS NULL OR title_key IS NULL OR edition_key IS NULL
                 OR language_keys IS NULL OR genre_keys IS NULL",
        )?
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
                row.get(5)?,
            ))
        })?
        .collect::<rusqlite::Result<_>>()?;
    if unfolded.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut update = tx.prepare_cached(
            "UPDATE usdb_songs SET artist_key = ?2, title_key = ?3, edition_key = ?4,
                 language_keys = ?5, genre_keys = ?6
             WHERE usdb_id = ?1",
        )?;
        for (id, artist, title, edition, language, genre) in unfolded {
            update.execute(params![
                id,
                normalise(&artist),
                normalise(&title),
                normalise(&edition),
                keys(&language),
                keys(&genre),
            ])?;
        }
    }
    tx.commit()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mirror_with(rows: &[(u32, &str, &str, f64, u32)]) -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&mut conn).unwrap();
        for (id, artist, title, rating, views) in rows {
            conn.execute(
                "INSERT INTO usdb_songs (usdb_id, artist, title, genre, edition, golden,
                     language, creator, rating, views, last_change, refetch)
                 VALUES (?1, ?2, ?3, '', '', 0, '', '', ?4, ?5, 0, 0)",
                params![id, artist, title, rating, views],
            )
            .unwrap();
        }
        conn
    }

    #[test]
    fn rows_stored_before_folding_are_folded_by_the_first_search() {
        let mut conn = mirror_with(&[(1, "Café Band", "ÉTÉ", 3.0, 1)]);
        let query = UsdbSearchQuery {
            search: Some("cafe".to_owned()),
            ..UsdbSearchQuery::default()
        };
        // NFKC plus case folding: "Café" folds to "café", not "cafe".
        assert_eq!(search(&mut conn, &query).unwrap().total, 0);
        let query = UsdbSearchQuery {
            search: Some("CAFÉ été".to_owned()),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(search(&mut conn, &query).unwrap().total, 1);
    }

    #[test]
    fn a_word_with_sql_wildcards_matches_only_itself() {
        let mut conn = mirror_with(&[(1, "100% Band", "a_b", 3.0, 1), (2, "Other", "axb", 3.0, 1)]);
        let query = |search: &str| UsdbSearchQuery {
            search: Some(search.to_owned()),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(search(&mut conn, &query("a_b")).unwrap().total, 1);
        assert_eq!(search(&mut conn, &query("%")).unwrap().total, 1);
    }

    #[test]
    fn ties_sort_by_the_other_value_then_by_id() {
        let mut conn = mirror_with(&[
            (3, "A", "x", 4.0, 10),
            (1, "B", "x", 4.0, 10),
            (2, "C", "x", 4.0, 20),
        ]);
        let mut ids = |sort| {
            search(
                &mut conn,
                &UsdbSearchQuery {
                    sort: Some(sort),
                    ..UsdbSearchQuery::default()
                },
            )
            .unwrap()
            .songs
            .iter()
            .map(|s| s.usdb_id)
            .collect::<Vec<_>>()
        };
        assert_eq!(ids(UsdbSort::Rating), [2, 1, 3]);
    }

    /// A song for [`mirror_of`]: id, artist, title, edition, language,
    /// genre, year, golden.
    type Row<'a> = (
        u32,
        &'a str,
        &'a str,
        &'a str,
        &'a str,
        &'a str,
        Option<u16>,
        bool,
    );

    fn mirror_of(rows: &[Row<'_>]) -> Connection {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::db::migrate(&mut conn).unwrap();
        for (id, artist, title, edition, language, genre, year, golden) in rows {
            conn.execute(
                "INSERT INTO usdb_songs (usdb_id, artist, title, genre, year, edition, golden,
                     language, creator, rating, views, last_change, refetch)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, '', 3.0, ?1, ?1, 0)",
                params![id, artist, title, genre, year, edition, golden, language],
            )
            .unwrap();
        }
        conn
    }

    fn catalogue() -> Connection {
        mirror_of(&[
            (
                1,
                "Queen",
                "Bohemian Rhapsody",
                "Greatest Hits",
                "English",
                "Rock",
                Some(1975),
                true,
            ),
            (
                2,
                "Placeholder",
                "Queen of Hearts",
                "",
                "English, German",
                "Pop, Rock",
                Some(1982),
                false,
            ),
            (
                3,
                "Band",
                "Song",
                "Queen Edition",
                "german",
                "Pop",
                Some(1989),
                false,
            ),
            (4, "Other", "Lied", "", "French", "Chanson", None, true),
        ])
    }

    fn ids(conn: &mut Connection, query: &UsdbSearchQuery) -> Vec<u32> {
        let mut ids: Vec<u32> = search(conn, query)
            .unwrap()
            .songs
            .iter()
            .map(|song| song.usdb_id)
            .collect();
        ids.sort_unstable();
        ids
    }

    #[test]
    fn the_words_match_in_the_field_asked_for() {
        let mut conn = catalogue();
        let queen = |field| UsdbSearchQuery {
            search: Some("queen".to_owned()),
            field,
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &queen(None)), [1, 2, 3]);
        assert_eq!(
            ids(&mut conn, &queen(Some(UsdbSearchField::All))),
            [1, 2, 3]
        );
        assert_eq!(ids(&mut conn, &queen(Some(UsdbSearchField::Artist))), [1]);
        assert_eq!(ids(&mut conn, &queen(Some(UsdbSearchField::Title))), [2]);
        assert_eq!(ids(&mut conn, &queen(Some(UsdbSearchField::Edition))), [3]);
    }

    #[test]
    fn a_song_is_in_each_language_and_genre_it_lists_compared_folded() {
        let mut conn = catalogue();
        let language = |language: &str| UsdbSearchQuery {
            language: Some(language.to_owned()),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &language("German")), [2, 3]);
        assert_eq!(ids(&mut conn, &language("ENGLISH")), [1, 2]);
        // A part matches whole: "Germ" is no language here.
        assert_eq!(ids(&mut conn, &language("Germ")), Vec::<u32>::new());
        let rock = UsdbSearchQuery {
            genre: Some("rock".to_owned()),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &rock), [1, 2]);
    }

    #[test]
    fn decade_golden_and_not_in_library_filter_and_combine() {
        let mut conn = catalogue();
        let eighties = UsdbSearchQuery {
            decade: Some(1980),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &eighties), [2, 3]);
        let golden = UsdbSearchQuery {
            golden: Some(true),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &golden), [1, 4]);
        conn.execute(
            "INSERT INTO library_files (path, mtime_ns, size, parser_version, duet,
                 txt_problems, file_references, playable, usdb_id)
             VALUES ('a/a.txt', 0, 0, 0, 0, '[]', '[]', 1, 1)",
            [],
        )
        .unwrap();
        let fresh = UsdbSearchQuery {
            golden: Some(true),
            not_in_library: Some(true),
            ..UsdbSearchQuery::default()
        };
        assert_eq!(ids(&mut conn, &fresh), [4]);
        let all = search(&mut conn, &UsdbSearchQuery::default()).unwrap();
        let in_library: Vec<u32> = all
            .songs
            .iter()
            .filter(|song| song.in_library)
            .map(|song| song.usdb_id)
            .collect();
        assert_eq!(in_library, [1]);
    }

    #[test]
    fn the_offset_pages_through_the_matches() {
        let rows: Vec<(u32, String)> = (1..=120).map(|id| (id, format!("Song {id}"))).collect();
        let mut conn = mirror_of(
            &rows
                .iter()
                .map(|(id, title)| (*id, "A", title.as_str(), "", "", "", None, false))
                .collect::<Vec<_>>(),
        );
        let mut page = |offset| {
            search(
                &mut conn,
                &UsdbSearchQuery {
                    offset,
                    ..UsdbSearchQuery::default()
                },
            )
            .unwrap()
        };
        let first = page(None);
        assert_eq!((first.total, first.offset, first.songs.len()), (120, 0, 50));
        // Most views first: views are the ids here.
        assert_eq!(first.songs[0].usdb_id, 120);
        let last = page(Some(100));
        assert_eq!((last.offset, last.songs.len()), (100, 20));
        assert_eq!(last.songs[19].usdb_id, 1);
    }

    #[test]
    fn each_facet_counts_with_every_filter_but_its_own() {
        let mut conn = catalogue();
        let query = UsdbSearchQuery {
            language: Some("German".to_owned()),
            ..UsdbSearchQuery::default()
        };
        let facets = facets(&mut conn, &query).unwrap();
        // Languages ignore the language filter: every language is offered.
        let languages: Vec<(&str, u32)> = facets
            .languages
            .iter()
            .map(|facet| (facet.name.as_str(), facet.count))
            .collect();
        assert_eq!(
            languages,
            [("English", 2), ("German", 2), ("French", 1)],
            "most songs first, then by name; one spelling per folded key"
        );
        // Genres and decades count the German songs only.
        let genres: Vec<(&str, u32)> = facets
            .genres
            .iter()
            .map(|facet| (facet.name.as_str(), facet.count))
            .collect();
        assert_eq!(genres, [("Pop", 2), ("Rock", 1)]);
        assert_eq!(
            facets.decades,
            [UsdbDecadeFacet {
                decade: 1980,
                count: 2
            }]
        );
    }

    #[test]
    fn keys_fold_and_split_a_usdb_list() {
        assert_eq!(keys("English, German"), ",english,german,");
        assert_eq!(keys(" Pop ,, Rock  n Roll"), ",pop,rock n roll,");
        assert_eq!(keys(""), ",,");
    }
}
