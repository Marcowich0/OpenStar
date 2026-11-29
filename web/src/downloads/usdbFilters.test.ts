import { describe, expect, it } from "vitest";

import {
  NO_FILTERS,
  activeFilters,
  clearFilters,
  facetsQuery,
  isNarrowed,
  searchQuery,
  withoutFilter,
} from "./usdbFilters";

describe("the Downloads page's search query", () => {
  it("sends only the order when nothing is asked for", () => {
    expect(searchQuery(NO_FILTERS)).toEqual({ sort: "views" });
    expect(facetsQuery(NO_FILTERS)).toEqual({});
    expect(isNarrowed(NO_FILTERS)).toBe(false);
  });

  it("sends the trimmed words, and the field only with words", () => {
    expect(
      searchQuery({ ...NO_FILTERS, search: "  queen ", field: "artist" }),
    ).toEqual({ search: "queen", field: "artist", sort: "views" });
    expect(searchQuery({ ...NO_FILTERS, field: "artist" })).toEqual({
      sort: "views",
    });
    expect(searchQuery({ ...NO_FILTERS, search: "queen" })).toEqual({
      search: "queen",
      sort: "views",
    });
  });

  it("sends each filter that is on, in a stable order", () => {
    const filters = {
      ...NO_FILTERS,
      language: "English",
      genre: "Rock",
      decade: 1980,
      golden: true,
      notInLibrary: true,
      sort: "rating" as const,
    };
    expect(Object.keys(searchQuery(filters))).toEqual([
      "language",
      "genre",
      "decade",
      "golden",
      "notInLibrary",
      "sort",
    ]);
    expect(activeFilters(filters)).toEqual([
      "language",
      "genre",
      "decade",
      "golden",
      "notInLibrary",
    ]);
  });

  it("turns one filter off, or every filter but keeps the words and order", () => {
    const filters = {
      ...NO_FILTERS,
      search: "queen",
      language: "English",
      golden: true,
      sort: "title" as const,
    };
    expect(activeFilters(withoutFilter(filters, "language"))).toEqual([
      "golden",
    ]);
    expect(clearFilters(filters)).toEqual({
      ...NO_FILTERS,
      search: "queen",
      sort: "title",
    });
    expect(isNarrowed(clearFilters(filters))).toBe(true);
  });
});
