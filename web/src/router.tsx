import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  Outlet,
  createBrowserHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  lazyRouteComponent,
  type RouterHistory,
} from "@tanstack/react-router";

import { createQueryClient } from "./api/queryClient";
import { validatePhoneSearch } from "./phone/phoneSearch";
import { validateStageSearch } from "./stageSearch";

// Every screen is loaded lazily, so each route's code is its own chunk: a
// Phone downloads only the Phone code. Keep this file free of static imports
// from `stage/`, `admin/` or `bridge/` (the code-split test checks it).

/** What every route's loaders get: the query client, to prefetch with. */
export interface RouterContext {
  queryClient: QueryClient;
}

const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: Outlet,
});

/** `/`: the Phone screens. `/?join=<code>` is the join QR code's link. */
const phoneRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: validatePhoneSearch,
  component: lazyRouteComponent(
    () => import("./phone/PhoneScreen"),
    "PhoneScreen",
  ),
});

/** `/stage`: the Stage. `?perf` and `?perf&lanes=8` are its performance check (#227). */
const stageRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/stage",
  validateSearch: validateStageSearch,
  component: lazyRouteComponent(
    () => import("./stage/StageScreen"),
    "StageScreen",
  ),
});

/**
 * `/stage/playback?song=<id>`: the playback check page that plays a Library
 * Song with no Party and shows its Song time (#155); a debug page beside the
 * sing scene (#164).
 */
const playbackRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/stage/playback",
  validateSearch: (search: Record<string, unknown>) => {
    const song = Number(search["song"]);
    return { song: Number.isInteger(song) ? song : undefined };
  },
  component: lazyRouteComponent(
    () => import("./stage/playback/PlaybackCheck"),
    "PlaybackCheck",
  ),
});

/** `/bridge`: the Mic bridge install page. The server's own files under `/bridge/` are not the app's. */
const bridgeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/bridge",
  component: lazyRouteComponent(
    () => import("./bridge/BridgeScreen"),
    "BridgeScreen",
  ),
});

/** `/admin`: the Admin area, with its four sections as child routes. */
const adminRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/admin",
  component: lazyRouteComponent(() => import("./admin/AdminArea"), "AdminArea"),
});

const adminIndexRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./admin/AdminHome"), "AdminHome"),
});

const downloadsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/downloads",
  component: lazyRouteComponent(() => import("./admin/Downloads"), "Downloads"),
});

/**
 * `/admin/songs`, and `?search=<words>` to open it searched: the Stage's Fix
 * the timing on a browser without the full Timing editor (`adminEntry.ts`).
 */
const songsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/songs",
  validateSearch: (search: Record<string, unknown>): { search?: string } => {
    const words = search["search"];
    return typeof words === "string" && words !== "" ? { search: words } : {};
  },
  component: lazyRouteComponent(() => import("./admin/Songs"), "SongsPage"),
});

/**
 * `/admin/songs/<id>/timing`: a Song's Timing editor (#218), a desktop view
 * of the Songs section. Opening it needs no PIN.
 */
const timingEditorRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/songs/$song/timing",
  params: {
    parse: ({ song }) => ({ song: Number(song) }),
    stringify: ({ song }) => ({ song: String(song) }),
  },
  component: lazyRouteComponent(
    () => import("./admin/timing/TimingEditorPage"),
    "TimingEditorPage",
  ),
});

const libraryProblemsRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/library-problems",
  component: lazyRouteComponent(
    () => import("./admin/LibraryProblems"),
    "LibraryProblems",
  ),
});

const profilesRoute = createRoute({
  getParentRoute: () => adminRoute,
  path: "/profiles",
  component: lazyRouteComponent(() => import("./admin/Profiles"), "Profiles"),
});

const routeTree = rootRoute.addChildren([
  phoneRoute,
  stageRoute,
  playbackRoute,
  bridgeRoute,
  adminRoute.addChildren([
    adminIndexRoute,
    downloadsRoute,
    songsRoute,
    timingEditorRoute,
    libraryProblemsRoute,
    profilesRoute,
  ]),
]);

/**
 * The app's router; tests pass a memory history. Every route renders inside
 * `queryClient`'s provider, so any screen can `useQuery`.
 */
export function createAppRouter(
  history: RouterHistory = createBrowserHistory(),
  queryClient: QueryClient = createQueryClient(),
) {
  return createRouter({
    routeTree,
    history,
    context: { queryClient },
    Wrap: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof createAppRouter>;
  }
}
