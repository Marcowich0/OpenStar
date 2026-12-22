// The Downloads page's browse half: the search box with where to search
// (everything, artist, title, edition or album), the sort and the filters
// (language, genre, decade, Golden Notes only, hide songs in the Library)
// beside the results, how many songs match, the filters that are on as
// chips to remove, and the results a page at a time. Everything runs on
// OpenStar's mirror of USDB's song list: a search never costs USDB a
// request. Each filter's counts come from `GET /api/usdb/facets`, with
// every other filter applied.
//
// On a narrow screen the sort and filters fold behind one button; from the
// container's `4xl` width they stand beside the results. Under the search
// box, `MakeSong` offers to make a song USDB does not have from a video.
// The page holds the filters, so they outlive a look at its other views.

import {
  keepPreviousData,
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type UseInfiniteQueryResult,
} from "@tanstack/react-query";
import { useDeferredValue, useId, useState, type ReactNode } from "react";
import {
  Button as AriaButton,
  Input,
  SearchField,
  ToggleButton,
  ToggleButtonGroup,
  type Key,
} from "react-aria-components";

import { usdbFacetsQuery, usdbSongsQuery } from "../api/queries";
import type { Job } from "../generated/Job";
import type { UsdbFacets } from "../generated/UsdbFacets";
import type { UsdbSearchField } from "../generated/UsdbSearchField";
import type { UsdbSearchResults } from "../generated/UsdbSearchResults";
import type { UsdbSort } from "../generated/UsdbSort";
import { t, type MessageKey } from "../i18n/t";
import { Icon } from "../ui/Icon";
import {
  activeFilters,
  clearFilters,
  facetsQuery,
  isNarrowed,
  searchQuery,
  withoutFilter,
  type FilterKey,
  type UsdbFilters,
} from "./usdbFilters";
import { MakeSong } from "./MakeSong";
import { UsdbSongRow } from "./UsdbSongRow";

const FIELDS: readonly UsdbSearchField[] = [
  "all",
  "artist",
  "title",
  "edition",
];

const FIELD_LABEL: Record<UsdbSearchField, MessageKey> = {
  all: "admin.downloads.field.all",
  artist: "admin.downloads.field.artist",
  title: "admin.downloads.field.title",
  edition: "admin.downloads.field.edition",
};

const FIELD_PLACEHOLDER: Record<UsdbSearchField, MessageKey> = {
  all: "admin.downloads.search.all",
  artist: "admin.downloads.search.artist",
  title: "admin.downloads.search.title",
  edition: "admin.downloads.search.edition",
};

const SORTS: readonly UsdbSort[] = [
  "views",
  "rating",
  "newest",
  "year",
  "artist",
  "title",
];

const SORT_LABEL: Record<UsdbSort, MessageKey> = {
  views: "admin.downloads.sort.views",
  rating: "admin.downloads.sort.rating",
  newest: "admin.downloads.sort.newest",
  year: "admin.downloads.sort.year",
  artist: "admin.downloads.sort.artist",
  title: "admin.downloads.sort.title",
};

/** How many values a facet shows before "Show all". */
const FACET_SHOWN = 8;

/** The one key of a single selection, `null` for none. */
function onlyKey(keys: Set<Key>): string | null {
  const [key] = [...keys];
  return key === undefined ? null : String(key);
}

const CHIP =
  "inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-passed px-3.5 py-1.5 text-base font-semibold text-ink-2 outline-none transition-colors duration-150 data-hovered:text-ink data-focus-visible:outline-4 data-focus-visible:outline-yellow data-selected:bg-ink-fill data-selected:text-white data-selected:shadow-ledge-ink";

export function UsdbBrowser({
  filters,
  setFilters,
  downloads,
  foldOwnerDetail = false,
}: {
  filters: UsdbFilters;
  setFilters: (change: (current: UsdbFilters) => UsdbFilters) => void;
  /** Each song's newest Download, by USDB id (`downloadsByUsdbId`). */
  downloads: ReadonlyMap<number, Job>;
  /** On the Stage: setup detail is folded "For the owner". */
  foldOwnerDetail?: boolean;
}) {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const shown = useDeferredValue(filters);
  const found = useInfiniteQuery({
    ...usdbSongsQuery(searchQuery(shown)),
    placeholderData: keepPreviousData,
  });
  const facets = useQuery({
    ...usdbFacetsQuery(facetsQuery(shown)),
    placeholderData: keepPreviousData,
  }).data;
  const on = activeFilters(filters).length;
  const update = (change: Partial<UsdbFilters>) => {
    setFilters((current) => ({ ...current, ...change }));
  };

  return (
    <div className="flex flex-col gap-5">
      <SearchBar filters={filters} update={update} />
      <MakeSong search={filters.search} foldOwnerDetail={foldOwnerDetail} />
      <div className="grid items-start gap-5 @4xl:grid-cols-[19rem_minmax(0,1fr)]">
        <div className="flex flex-col gap-3">
          <AriaButton
            aria-expanded={filtersOpen}
            onPress={() => {
              setFiltersOpen((open) => !open);
            }}
            className="inline-flex min-h-12 cursor-pointer items-center justify-between gap-3 rounded-full bg-surface px-5 text-lg font-semibold text-ink shadow-ledge outline-none data-focus-visible:outline-6 data-focus-visible:outline-yellow @4xl:hidden"
          >
            {on === 0
              ? t("admin.downloads.filters")
              : t("admin.downloads.filters.on", { count: on })}
            <Icon
              name="chevron"
              className={`size-5 transition-transform duration-200 ${filtersOpen ? "-rotate-90" : "rotate-90"}`}
            />
          </AriaButton>
          <div className={filtersOpen ? "flex" : "hidden @4xl:flex"}>
            <FilterPanel
              filters={filters}
              facets={facets}
              update={update}
              clear={() => {
                setFilters(clearFilters);
              }}
            />
          </div>
        </div>
        <Results
          filters={filters}
          found={found}
          downloads={downloads}
          remove={(key) => {
            setFilters((current) => withoutFilter(current, key));
          }}
          clear={() => {
            setFilters(clearFilters);
          }}
        />
      </div>
    </div>
  );
}

function SearchBar({
  filters,
  update,
}: {
  filters: UsdbFilters;
  update: (change: Partial<UsdbFilters>) => void;
}) {
  return (
    <div className="flex flex-col gap-3 rounded-card-sm bg-surface p-4 shadow-ledge-lg">
      <SearchField
        aria-label={t("admin.downloads.search")}
        data-search-box=""
        value={filters.search}
        onChange={(search) => {
          update({ search });
        }}
        className="flex h-14 min-w-0 items-center gap-3 rounded-full bg-cream px-5 ring-2 ring-ledge focus-within:ring-ink"
      >
        <Icon name="search" className="size-6 shrink-0 text-ink-2" />
        <Input
          // The Stage's focus ring reaches it on the Stage's Downloads page.
          data-stage-focus=""
          placeholder={t(FIELD_PLACEHOLDER[filters.field])}
          autoComplete="off"
          className="min-w-0 grow bg-transparent text-xl text-ink outline-none placeholder:text-mute [&::-webkit-search-cancel-button]:hidden"
        />
        {filters.search === "" ? null : (
          <AriaButton
            aria-label={t("admin.downloads.clearSearch")}
            className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-ink-2 outline-none data-focus-visible:outline-4 data-focus-visible:outline-yellow data-hovered:bg-passed"
          >
            <Icon name="close" className="size-5" />
          </AriaButton>
        )}
      </SearchField>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-semibold text-ink-2">
          {t("admin.downloads.field")}
        </span>
        <ToggleButtonGroup
          aria-label={t("admin.downloads.field")}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[filters.field]}
          onSelectionChange={(keys) => {
            const key = onlyKey(keys);
            const field = FIELDS.find((one) => one === key);
            if (field !== undefined) update({ field });
          }}
          className="flex flex-wrap gap-x-2 gap-y-3"
        >
          {FIELDS.map((field) => (
            <ToggleButton key={field} id={field} className={CHIP}>
              {t(FIELD_LABEL[field])}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </div>
    </div>
  );
}

function FilterPanel({
  filters,
  facets,
  update,
  clear,
}: {
  filters: UsdbFilters;
  facets: UsdbFacets | undefined;
  update: (change: Partial<UsdbFilters>) => void;
  clear: () => void;
}) {
  const decadeName = (decade: number) =>
    t("admin.downloads.decadeName", { decade: String(decade) });
  return (
    <div className="flex w-full flex-col gap-5 rounded-card-sm bg-surface p-5 shadow-ledge-lg">
      <Group label={t("admin.downloads.sort")}>
        <ToggleButtonGroup
          aria-label={t("admin.downloads.sort")}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={[filters.sort]}
          onSelectionChange={(keys) => {
            const key = onlyKey(keys);
            const sort = SORTS.find((one) => one === key);
            if (sort !== undefined) update({ sort });
          }}
          className="flex flex-wrap gap-x-2 gap-y-3"
        >
          {SORTS.map((sort) => (
            <ToggleButton key={sort} id={sort} className={CHIP}>
              {t(SORT_LABEL[sort])}
            </ToggleButton>
          ))}
        </ToggleButtonGroup>
      </Group>

      <div className="flex flex-col gap-2">
        <ToggleButton
          isSelected={filters.golden}
          onChange={(golden) => {
            update({ golden });
          }}
          className={CHIP}
        >
          {t("admin.downloads.golden")}
        </ToggleButton>
        <ToggleButton
          isSelected={filters.notInLibrary}
          onChange={(notInLibrary) => {
            update({ notInLibrary });
          }}
          className={CHIP}
        >
          {t("admin.downloads.notInLibrary")}
        </ToggleButton>
      </div>

      <Facet
        label={t("admin.downloads.language")}
        values={(facets?.languages ?? []).map(({ name, count }) => ({
          key: name,
          label: name,
          count,
        }))}
        selected={filters.language}
        onSelect={(language) => {
          update({ language });
        }}
      />
      <Facet
        label={t("admin.downloads.genre")}
        values={(facets?.genres ?? []).map(({ name, count }) => ({
          key: name,
          label: name,
          count,
        }))}
        selected={filters.genre}
        onSelect={(genre) => {
          update({ genre });
        }}
      />
      <Facet
        label={t("admin.downloads.decade")}
        values={(facets?.decades ?? []).map(({ decade, count }) => ({
          key: String(decade),
          label: decadeName(decade),
          count,
        }))}
        selected={filters.decade === null ? null : String(filters.decade)}
        selectedLabel={
          filters.decade === null ? undefined : decadeName(filters.decade)
        }
        onSelect={(decade) => {
          update({ decade: decade === null ? null : Number(decade) });
        }}
      />

      {activeFilters(filters).length === 0 ? null : (
        <AriaButton
          onPress={clear}
          className="self-start rounded-full text-base font-semibold text-ink underline underline-offset-4 outline-none data-focus-visible:outline-4 data-focus-visible:outline-yellow"
        >
          {t("admin.downloads.clearFilters")}
        </AriaButton>
      )}
    </div>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-base font-bold text-ink">{label}</h4>
      {children}
    </div>
  );
}

interface FacetValue {
  key: string;
  label: string;
  count: number;
}

/**
 * One facet: its most common values as chips with their counts, the rest
 * behind "Show all". One value at a time; pressing it again lets it go. The
 * chosen value stays shown even when no song has it any more.
 */
function Facet({
  label,
  values,
  selected,
  selectedLabel,
  onSelect,
}: {
  label: string;
  values: FacetValue[];
  selected: string | null;
  selectedLabel?: string | undefined;
  onSelect: (key: string | null) => void;
}) {
  const [all, setAll] = useState(false);
  const listed =
    selected === null || values.some((value) => value.key === selected)
      ? values
      : [
          { key: selected, label: selectedLabel ?? selected, count: 0 },
          ...values,
        ];
  const shown = all
    ? listed
    : listed.filter(
        (value, index) => index < FACET_SHOWN || value.key === selected,
      );
  if (listed.length === 0) return null;
  return (
    <Group label={label}>
      <ToggleButtonGroup
        aria-label={label}
        selectionMode="single"
        selectedKeys={selected === null ? [] : [selected]}
        onSelectionChange={(keys) => {
          onSelect(onlyKey(keys));
        }}
        className="flex flex-wrap gap-x-2 gap-y-3"
      >
        {shown.map((value) => (
          <ToggleButton key={value.key} id={value.key} className={CHIP}>
            <span className="truncate">{value.label}</span>{" "}
            <span className="text-sm font-medium tabular-nums opacity-75">
              {t("admin.downloads.count", { count: value.count })}
            </span>
          </ToggleButton>
        ))}
      </ToggleButtonGroup>
      {listed.length > FACET_SHOWN ? (
        <AriaButton
          onPress={() => {
            setAll((open) => !open);
          }}
          className="self-start rounded-full text-base font-semibold text-ink underline underline-offset-4 outline-none data-focus-visible:outline-4 data-focus-visible:outline-yellow"
        >
          {all
            ? t("admin.downloads.showFewer")
            : t("admin.downloads.showAll", { count: listed.length })}
        </AriaButton>
      ) : null}
    </Group>
  );
}

const FILTER_NAME: Record<FilterKey, (filters: UsdbFilters) => string> = {
  language: (filters) => filters.language ?? "",
  genre: (filters) => filters.genre ?? "",
  decade: (filters) =>
    t("admin.downloads.decadeName", { decade: String(filters.decade) }),
  golden: () => t("admin.downloads.golden"),
  notInLibrary: () => t("admin.downloads.notInLibrary"),
};

function Results({
  filters,
  found,
  downloads,
  remove,
  clear,
}: {
  filters: UsdbFilters;
  found: UseInfiniteQueryResult<InfiniteData<UsdbSearchResults>>;
  downloads: ReadonlyMap<number, Job>;
  remove: (key: FilterKey) => void;
  clear: () => void;
}) {
  const headingId = useId();
  const pages = found.data?.pages;
  const total = pages?.[0]?.total;
  const songs = pages?.flatMap((page) => page.songs) ?? [];
  const narrowed = isNarrowed(filters);
  const on = activeFilters(filters);

  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-4 rounded-card-sm bg-surface p-5 shadow-ledge-lg"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3
          id={headingId}
          role="status"
          className="text-2xl font-bold text-ink"
          aria-busy={found.isFetching && !found.isFetchingNextPage}
        >
          {total === undefined
            ? t(
                found.isError
                  ? "admin.downloads.failed"
                  : "admin.downloads.loading",
              )
            : narrowed
              ? t("admin.downloads.matches", { count: total })
              : t("admin.downloads.all", { count: total })}
        </h3>
      </div>
      {on.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2">
          {on.map((key) => (
            <li key={key}>
              <AriaButton
                aria-label={t("admin.downloads.removeFilter", {
                  name: FILTER_NAME[key](filters),
                })}
                onPress={() => {
                  remove(key);
                }}
                className="inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-ink-fill px-3.5 text-base font-semibold text-white shadow-ledge-ink outline-none data-focus-visible:outline-4 data-focus-visible:outline-yellow"
              >
                {FILTER_NAME[key](filters)}
                <Icon name="close" className="size-4" />
              </AriaButton>
            </li>
          ))}
        </ul>
      )}

      {total === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center">
          <p className="text-xl font-semibold text-ink">
            {t(narrowed ? "admin.downloads.none" : "admin.downloads.empty")}
          </p>
          <p className="text-base text-ink-2">
            {t(
              narrowed
                ? "admin.downloads.noneHint"
                : "admin.downloads.emptyHint",
            )}
          </p>
          {on.length === 0 ? null : (
            <AriaButton
              onPress={clear}
              className="mt-2 inline-flex min-h-12 cursor-pointer items-center rounded-full bg-cream px-5 text-lg font-semibold text-ink shadow-ledge-sm outline-none data-focus-visible:outline-6 data-focus-visible:outline-yellow"
            >
              {t("admin.downloads.clearFilters")}
            </AriaButton>
          )}
        </div>
      ) : songs.length > 0 ? (
        <ul
          aria-label={t("admin.downloads.list")}
          className="grid gap-1 @6xl:grid-cols-2 @6xl:gap-x-4"
        >
          {songs.map((song) => (
            <UsdbSongRow
              key={song.usdbId}
              song={song}
              job={downloads.get(song.usdbId)}
            />
          ))}
        </ul>
      ) : null}

      {total !== undefined && songs.length > 0 && songs.length < total ? (
        <div className="flex flex-col items-center gap-2 pt-2">
          <AriaButton
            isDisabled={!found.hasNextPage || found.isFetchingNextPage}
            onPress={() => {
              void found.fetchNextPage();
            }}
            className="inline-flex min-h-12 cursor-pointer items-center rounded-full bg-cream px-6 text-lg font-semibold text-ink shadow-ledge-sm outline-none data-disabled:cursor-default data-disabled:opacity-60 data-focus-visible:outline-6 data-focus-visible:outline-yellow data-pressed:scale-95"
          >
            {found.isFetchingNextPage
              ? t("admin.downloads.loadingMore")
              : t("admin.downloads.loadMore")}
          </AriaButton>
          <p className="text-base text-ink-2">
            {t("admin.downloads.showing", { shown: songs.length, total })}
          </p>
        </div>
      ) : null}
    </section>
  );
}
