// What the Downloads page searches for: the words, where they must appear,
// the filters and the order, and the `UsdbSearchQuery` the server gets for
// them. Defaults are left out of the query, so the first search is
// `?sort=views`.

import type { UsdbSearchField } from "../generated/UsdbSearchField";
import type { UsdbSearchQuery } from "../generated/UsdbSearchQuery";
import type { UsdbSort } from "../generated/UsdbSort";

export interface UsdbFilters {
  search: string;
  field: UsdbSearchField;
  /** A language as the facets name it; `null` for any. */
  language: string | null;
  /** A genre as the facets name it; `null` for any. */
  genre: string | null;
  /** A decade's first year; `null` for any. */
  decade: number | null;
  golden: boolean;
  notInLibrary: boolean;
  sort: UsdbSort;
}

export const NO_FILTERS: UsdbFilters = {
  search: "",
  field: "all",
  language: null,
  genre: null,
  decade: null,
  golden: false,
  notInLibrary: false,
  sort: "views",
};

/** The filters that narrow the results (not the words, field or order). */
export type FilterKey =
  "language" | "genre" | "decade" | "golden" | "notInLibrary";

const FILTER_KEYS: readonly FilterKey[] = [
  "language",
  "genre",
  "decade",
  "golden",
  "notInLibrary",
];

/** The query for the facets: the words and filters, in a stable order. */
export function facetsQuery(filters: UsdbFilters): UsdbSearchQuery {
  const words = filters.search.trim();
  const query: UsdbSearchQuery = {};
  if (words !== "") {
    query.search = words;
    if (filters.field !== "all") query.field = filters.field;
  }
  if (filters.language !== null) query.language = filters.language;
  if (filters.genre !== null) query.genre = filters.genre;
  if (filters.decade !== null) query.decade = filters.decade;
  if (filters.golden) query.golden = true;
  if (filters.notInLibrary) query.notInLibrary = true;
  return query;
}

/** The query for the results: the facets' query and the order. */
export function searchQuery(filters: UsdbFilters): UsdbSearchQuery {
  return { ...facetsQuery(filters), sort: filters.sort };
}

/** The filters that are on, in the page's order. */
export function activeFilters(filters: UsdbFilters): FilterKey[] {
  return FILTER_KEYS.filter((key) => {
    const value = filters[key];
    return value !== null && value !== false;
  });
}

/** `filters` with the filter `key` off. */
export function withoutFilter(
  filters: UsdbFilters,
  key: FilterKey,
): UsdbFilters {
  return { ...filters, [key]: NO_FILTERS[key] };
}

/** `filters` with every filter off; the words, field and order stay. */
export function clearFilters(filters: UsdbFilters): UsdbFilters {
  return activeFilters(filters).reduce(withoutFilter, filters);
}

/** Whether the results are narrowed at all (words or a filter). */
export function isNarrowed(filters: UsdbFilters): boolean {
  return filters.search.trim() !== "" || activeFilters(filters).length > 0;
}
