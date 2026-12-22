import {
  lazy,
  StrictMode,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import {
  createBrowserRouter,
  Outlet,
  ScrollRestoration,
  useLocation,
  useMatches,
  useNavigate,
  useNavigationType,
} from "react-router";
// The DOM provider: without it a navigation cannot ask for flushSync.
import { RouterProvider } from "react-router/dom";
import { Shell } from "./components/Shell.tsx";
import { noteLocation } from "./entry.ts";
import { appPath, canonicalPath, legacyPages } from "./routes.ts";
import { tabTitleOfPage } from "./tab-title.ts";
import type { Section } from "./topbar.ts";
import { watchAddress, watchQuery } from "./watch-url.ts";

const Home = lazy(async () => ({ default: (await import("./components/Home.tsx")).Home }));
const Watch = lazy(async () => ({ default: (await import("./components/watch/Watch.tsx")).Watch }));

// Clean up old bookmarks before the router records its initial history entry.
const url = new URL(location.href);
const canonical = canonicalPath(url);
if (canonical !== url.pathname + url.search + url.hash)
  history.replaceState(history.state, "", canonical);

// Never keep the submitted URL in browser history or router state.
function readQuickAdd() {
  if (location.pathname !== "/account" || location.search !== "?quick-add") return "";
  const fragment = location.hash.slice(1);
  history.replaceState(history.state, "", location.pathname + location.search);
  try {
    return decodeURIComponent(fragment);
  } catch {
    return "";
  }
}
const quickAdd = readQuickAdd();

function RouteFailure() {
  return (
    <section role="alert">
      <h1>Page unavailable</h1>
      <p>We couldn’t load this page. Check your connection and try again.</p>
      <button type="button" onClick={() => location.reload()}>
        Reload page
      </button>{" "}
      <a href="/">Return home</a>
    </section>
  );
}

function Missing() {
  return (
    <>
      <h1>Page not found</h1>
      <a href="/">Return home</a>
    </>
  );
}

function Index() {
  return new URLSearchParams(useLocation().search).has("broadcast") ? null : <Home />;
}

const Account = lazy(async () => ({ default: (await import("./components/Account.tsx")).Account }));
const QuickAdd = lazy(async () => ({
  default: (await import("./components/QuickAdd.tsx")).QuickAdd,
}));
function AccountPage() {
  if (useLocation().search !== "?quick-add") return <Account />;
  return window.top === window ? (
    <QuickAdd url={quickAdd} />
  ) : (
    <p>Open quick add in its own tab.</p>
  );
}

const ProducerDesk = lazy(async () => ({
  default: (await import("./components/ProducerDesk.tsx")).ProducerDesk,
}));
const SharedShelf = lazy(async () => ({
  default: (await import("./components/Shelves.tsx")).SharedShelf,
}));
const ActivityWindow = lazy(async () => ({
  default: (await import("./components/ActivityFeed.tsx")).ActivityWindow,
}));
function Desk() {
  return new URLSearchParams(useLocation().search).has("shelf") ? (
    <SharedShelf />
  ) : (
    <ProducerDesk />
  );
}

const Channel = lazy(async () => ({ default: (await import("./components/Channel.tsx")).Channel }));
function ChannelPage() {
  const { pathname } = useLocation();
  return appPath(pathname) ? <Channel /> : <Missing />;
}

// The player lives in the layout, so it outlasts these routes; only a malformed address shows here.
function WatchRoute() {
  const { pathname, search } = useLocation();
  return watchQuery(pathname, search) === undefined ? <Missing /> : null;
}

const pages = [
  { path: "/", title: "Zaal home", section: "home", sidebar: true, load: async () => Index },
  {
    path: "/browse",
    title: "Zaal live channels",
    section: "directory",
    sidebar: true,
    load: async () => (await import("./components/Directory.tsx")).Directory,
  },
  {
    path: "/following",
    title: "Following · Zaal",
    section: "following",
    sidebar: true,
    load: async () => (await import("./components/Following.tsx")).Following,
  },
  {
    path: "/category",
    title: "Category · Zaal",
    section: "category",
    sidebar: true,
    load: async () => (await import("./components/Category.tsx")).Category,
  },
  {
    path: "/search",
    title: "Search Zaal",
    load: async () => (await import("./components/Search.tsx")).Search,
  },
  {
    path: "/playlists",
    title: "Zaal playlists",
    load: async () => (await import("./playlist.tsx")).PlaylistPage,
  },
  { path: "/tag", title: "Zaal tags", load: async () => (await import("./tag.tsx")).TagPage },
  {
    path: "/moderate",
    title: "Zaal moderation",
    load: async () => (await import("./components/Moderate.tsx")).Moderate,
  },
  {
    path: "/account",
    title: "Zaal account",
    section: "account",
    load: async () => AccountPage,
  },
  {
    path: "/desk",
    title: "Zaal producer desk",
    load: async () => Desk,
  },
  {
    path: "/clips",
    title: "Zaal clips",
    load: async () => (await import("./components/ClipLibrary.tsx")).ClipLibrary,
  },
  {
    path: "/clips/:id",
    title: "Zaal clip",
    load: async () => (await import("./components/ClipPage.tsx")).ClipPage,
  },
  { path: "/watch/*", title: "Page not found · Zaal", load: async () => WatchRoute },
  {
    path: "/:channel",
    title: "Channel · Zaal",
    sidebar: true,
    load: async () => ChannelPage,
  },
  { path: "*", title: "Page not found · Zaal", load: async () => Missing },
] satisfies {
  path: string;
  title: string;
  section?: Section;
  sidebar?: boolean;
  load: () => Promise<React.ComponentType>;
}[];

// A new watch link starts a session. The player's own recording URL updates
// replace the current entry and keep the same video and chat mounted.
function PlayerSlot() {
  const { pathname, search, key } = useLocation();
  // Both forms of a watch address give the same query, so changing form keeps the player.
  const query = watchQuery(pathname, search);
  const active = query !== undefined;
  const action = useNavigationType();
  const navigate = useNavigate();
  const [session, setSession] = useState<{ search: string; key: string }>();
  if (query !== undefined && session?.search !== query) {
    setSession({ search: query, key: action === "REPLACE" && session ? session.key : key });
  }
  const update = useCallback(
    (next: string) => {
      if (query === undefined) return;
      const address = watchAddress(next);
      if (address !== watchAddress(query))
        void navigate(address, { replace: true, preventScrollReset: true });
    },
    [query, navigate],
  );
  if (!session) return null;
  return (
    <Suspense fallback={active ? <p role="status">Opening player…</p> : null}>
      <Watch
        key={session.key}
        search={session.search}
        minimized={!active}
        onSearchChange={update}
        onClose={() => {
          setSession(undefined);
          if (active) void navigate("/", { replace: true });
        }}
        onRestore={() => void navigate(watchAddress(session.search))}
      />
    </Suspense>
  );
}

function resourceKey(pathname: string, params: URLSearchParams) {
  switch (pathname) {
    case "/search":
      return `search:${params.get("q")}`;
    case "/category":
      return `category:${params.get("name")}`;
    case "/playlists":
      return `playlists:${params.get("id")}`;
    case "/desk":
    case "/moderate":
    case "/tag":
      return `${pathname}?${params}`;
    default:
      return pathname;
  }
}

function Layout() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  // While rendering, so the player, which loads after this, finds the page before it.
  noteLocation(pathname);
  const routeId = useMatches().at(-1)?.id;
  const page = pages.find((p) => p.path === routeId);
  const params = new URLSearchParams(search);
  const watching = watchQuery(pathname, search) !== undefined;
  const title = watching ? "Zaal watch" : page?.title;
  // A changed resource gets fresh local state. Tab/filter changes stay in place.
  const resource = watching ? "watch" : resourceKey(pathname, params);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new resource starts at its main landmark, even when two resources have the same title.
  useLayoutEffect(() => {
    if (title) tabTitleOfPage.setBase(title);
    document.getElementById("main")?.focus({ preventScroll: true });
  }, [resource, title]);

  // Cards and notifications include ordinary links supplied by the API.
  // Leave modified clicks, downloads, in-page anchors and separate documents alone.
  useEffect(() => {
    function follow(e: MouseEvent) {
      if (e.defaultPrevented || e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)
        return;
      const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
      if (
        !(a instanceof HTMLAnchorElement) ||
        a.target ||
        a.hasAttribute("download") ||
        a.getAttribute("href")?.startsWith("#")
      )
        return;
      if (!URL.canParse(a.href)) return;
      const url = new URL(a.href);
      if (url.origin !== location.origin) return;
      const path = legacyPages.get(url.pathname) ?? url.pathname;
      if (!appPath(path)) return;
      // Verification and quick-add links must start in their own document.
      if (path === "/account" && (url.search === "?quick-add" || url.hash.includes("="))) return;
      e.preventDefault();
      void navigate(canonicalPath(url));
    }
    document.addEventListener("click", follow);
    return () => document.removeEventListener("click", follow);
  }, [navigate]);
  // The desk's popped-out activity feed is a small window of its own, without the site's header.
  if (pathname === "/desk" && params.get("popout") === "activity")
    return (
      <main id="main" tabIndex={-1} className="shell-main">
        <h1>Channel activity</h1>
        <Suspense fallback={<p role="status">Loading page…</p>}>
          <ActivityWindow />
        </Suspense>
      </main>
    );
  return (
    <Shell
      go={navigate}
      menuKey={resource}
      current={watching ? undefined : page?.section}
      sidebar={page?.sidebar}
      app={watching}
    >
      {!pathname.startsWith("/clips/") && <PlayerSlot />}
      <Suspense fallback={<p role="status">Loading page…</p>}>
        <Outlet key={resource} />
      </Suspense>
      <ScrollRestoration />
    </Shell>
  );
}

const router = createBrowserRouter([
  {
    Component: Layout,
    ErrorBoundary: RouteFailure,
    HydrateFallback: () => <p role="status">Loading Zaal…</p>,
    children: pages.map(({ path, load }) => ({
      id: path,
      path,
      caseSensitive: true,
      ErrorBoundary: RouteFailure,
      lazy: async () => ({ Component: await load() }),
    })),
  },
]);
// The canonical address controld wrote (control/card) is the first page's. Phones share that
// address, so it goes once the app moves on.
const firstPage = location.pathname;
const stopWatching = router.subscribe((state) => {
  if (state.location.pathname === firstPage) return;
  document.querySelector('link[rel="canonical"]')?.remove();
  stopWatching();
});
const root = document.getElementById("root");
if (!root) throw new Error("page has no #root element");
createRoot(root).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
