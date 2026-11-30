"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { docsOfKind, type DocKind, type Folder, type FolderDocs, type LessonRef, type VaultTree } from "@/lib/vault/types";
import { pruneRecent, pushRecent, type RecentEntry } from "@/lib/vault/recent";
import type { SidebarPrefs } from "@/lib/vault/sidebar";
import {
  pruneFavorites,
  readFavorites,
  toggleFavorite,
  type FavoriteEntry,
} from "@/lib/vault/favorites";
import FileTree from "../sidebar/FileTree";
import RecentFiles from "../sidebar/RecentFiles";
import FavoriteFiles from "../sidebar/FavoriteFiles";
import SearchResults from "../sidebar/SearchResults";
import LessonViewer from "../viewer/LessonViewer";
import NewFolderModal from "../modals/NewFolderModal";
import GenerateModal from "../modals/GenerateModal";
import CheatsheetModal from "../modals/CheatsheetModal";
import SheetView from "../sheet/SheetView";
import SignInModal from "../modals/SignInModal";
import GenerateJobList from "../generate/GenerateJobList";
import { useGenerateJobs } from "../generate/GenerateJobsProvider";
import { useToast } from "../toast/ToastProvider";
import NotificationsProvider from "../collab/NotificationsProvider";
import NotificationsPanel from "../collab/NotificationsPanel";
import SidebarNav from "./SidebarNav";
import ContentTopBar from "./ContentTopBar";
import AccountControl from "../collab/AccountControl";
import AccountPanel from "../account/AccountPanel";
import DiscoverPanel from "../collab/DiscoverPanel";
import FeedPanel from "../collab/FeedPanel";
import ProfilePanel from "../collab/ProfilePanel";
import PeoplePanel from "../collab/PeoplePanel";
import FolderManagePanel from "../collab/FolderManagePanel";
import ThemeToggle from "../theme/ThemeToggle";
import RefreshIcon from "../icons/RefreshIcon";
import SearchIcon from "../icons/SearchIcon";
import SidebarIcon from "../icons/SidebarIcon";
import UploadIcon from "../icons/UploadIcon";
import SheetIcon from "../icons/SheetIcon";
import PlusIcon from "../icons/PlusIcon";
import CloseIcon from "../icons/CloseIcon";
import BrandMark from "../icons/BrandMark";

/** What the content column is showing instead of the open document. */
type Overlay =
  | { kind: "profile" }
  | { kind: "discover" }
  | { kind: "people" }
  | { kind: "user"; username: string }
  | { kind: "notifications" }
  | { kind: "manage"; slug: string };

export default function AppShell() {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  // slug -> display name, for the surfaces that only hold a folder slug
  // (Recent, Favorites, Search, the live generation list) and would
  // otherwise fall back to de-slugifying it — stale the moment a folder is
  // renamed to something that doesn't match its slug.
  const folderNames = useMemo(
    () => Object.fromEntries((folders ?? []).map((f) => [f.name, f.displayName])),
    [folders]
  );
  // Documents, per folder, fetched the first time a folder is opened. An
  // absent key means "not fetched yet", which is what the tree draws a
  // placeholder for — it is not the same as a folder with no lessons.
  const [docs, setDocs] = useState<Record<string, FolderDocs>>({});
  const [selected, setSelected] = useState<LessonRef | null>(null);
  const [showNewFolder, setShowNewFolder] = useState(false);
  // `true` opens the form; a job id opens that run's log instead.
  const [showGenerate, setShowGenerate] = useState<boolean | string>(false);
  // Same shape: true opens the cheatsheet form, a job id opens its log.
  const [showSheet, setShowSheet] = useState<boolean | string>(false);
  const [showSignIn, setShowSignIn] = useState(false);
  // What the content column is showing instead of the document. The account
  // editor and the sharing console both take it over rather than navigating
  // away, so opening either doesn't tear down the workspace and closing it puts
  // the reader back on the document they left. One value, not a boolean each:
  // two panes cannot be open at once, and this is what says so.
  const [overlay, setOverlay] = useState<Overlay | null>(null);
  // undefined until the first status check answers — avoids flashing a
  // "signed out" warning during the initial load.
  const [signedIn, setSignedIn] = useState<boolean | undefined>(undefined);
  // undefined until the first check answers. false means this machine has no
  // `claude` on PATH at all — distinct from signedIn===false (installed but
  // logged out), which offers a sign-in button instead of this dead end.
  const [cliInstalled, setCliInstalled] = useState<boolean | undefined>(undefined);
  // Hideable at every width: an off-canvas drawer below `lg`, a static column
  // from `lg` up. Starts closed and opens on wide screens after mount, since
  // the viewport isn't known during the server render.
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [query, setQuery] = useState("");
  // The submitted search term — separate from `query` (the live input value)
  // because search now waits for Enter instead of firing per keystroke, and an
  // empty search must show nothing rather than everything.
  const [submittedQuery, setSubmittedQuery] = useState("");
  // The reader's own arrangement of the tree: their folder groups, and which
  // folders sit in one or are hidden. Null until read, and on a server with
  // no accounts — then the sidebar is a plain list.
  const [sidebar, setSidebar] = useState<SidebarPrefs | null>(null);
  const [recent, setRecent] = useState<RecentEntry[]>([]);
  const [favorites, setFavorites] = useState<FavoriteEntry[]>([]);
  // Generation jobs are owned above this component so they survive the dialog
  // closing; this only reads them.
  const { completedTick, jobs: generateJobs } = useGenerateJobs();
  const toast = useToast();

  // Null until the open document's folder has been fetched, which is why
  // onSelect asks for it: the title is what files the document under "Recent".
  const currentTitle = (() => {
    if (!selected) return null;
    const d = docs[selected.folder];
    const list = d && docsOfKind(d, selected.kind);
    return list?.find((l) => l.id === selected.id)?.title ?? null;
  })();

  // Kept in Supabase per reader, read separately from the tree and merged by
  // slug. A failure (signed out, no accounts on this server) leaves the
  // arrangement as it was — at worst a plain list.
  const refreshSidebar = useCallback(async () => {
    try {
      const res = await fetch("/api/sidebar", { cache: "no-store" });
      if (!res.ok) return;
      setSidebar((await res.json()) as SidebarPrefs);
    } catch {
      // keep what is on screen
    }
  }, []);

  // The document cache, readable from callbacks that must not re-subscribe when
  // it changes — `refreshTree` re-reads every folder already fetched, and would
  // otherwise be a new function on every fetch, re-running the effects that
  // depend on it. The state above is the render copy; this is the current one.
  const docsRef = useRef<Record<string, FolderDocs>>({});
  // Folders with a request in flight, so an open, a re-render and a refresh
  // don't each fire their own.
  const loading = useRef<Set<string>>(new Set());
  // Each folder's last-seen change stamp, so a tree re-read can tell which open
  // folders hold documents that moved since. A ref for the same reason as
  // `docsRef`: the comparison must not re-run the effects that own it.
  const stamps = useRef<Map<string, string | null>>(new Map());

  const fetchDocs = useCallback(async (name: string) => {
    if (loading.current.has(name)) return;
    loading.current.add(name);
    try {
      const res = await fetch(`/api/folders/${encodeURIComponent(name)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data: FolderDocs = await res.json();
      docsRef.current = {
        ...docsRef.current,
        [name]: { lessons: data.lessons ?? [], quizzes: data.quizzes ?? [], sheets: data.sheets ?? [] },
      };
      setDocs(docsRef.current);
    } catch {
      // Leave the folder unfetched rather than caching an empty one: the row
      // keeps its placeholder, and the next open (or refresh) tries again.
    } finally {
      loading.current.delete(name);
    }
  }, []);

  // Called when a folder is opened, and for the folder holding the selection.
  // Idempotent — a folder already fetched costs nothing.
  const openFolder = useCallback(
    (name: string) => {
      if (docsRef.current[name]) return;
      fetchDocs(name);
    },
    [fetchDocs]
  );

  // Re-reads the folder list and prunes recents/favourites against it — one
  // request, regardless of how many folders the reader has open. This is the
  // automatic path (focus, visibility, the interval below): it answers "did a
  // folder appear or disappear" without paying for every open folder's
  // documents or the tag list on every check.
  //
  // `passive` is only true for the focus/visibility auto-check below, where a
  // few seconds of staleness is fine — it lets the browser reuse a cached
  // response instead of forcing a Supabase round trip on every alt-tab (the
  // route's own `stale-while-revalidate`, see app/api/tree/route.ts). Every
  // caller that must see the effect of its own action immediately — mount,
  // the manual refresh button, a folder create/delete — keeps forcing
  // `no-store`.
  const refreshFolderNames = useCallback(async (passive = false) => {
    // An unreachable server (restarting, the network dropped) or an error
    // reply keeps the tree that is on screen — an error body has no folders,
    // and treating it as an empty list would wipe the sidebar. The focus
    // refresh says nothing; the refresh button and first load say why.
    let res: Response;
    try {
      res = await fetch("/api/tree", passive ? {} : { cache: "no-store" });
    } catch {
      if (!passive) toast.error("Couldn't reach the app server — the folder list wasn't refreshed.");
      return;
    }
    if (!res.ok) {
      if (!passive) toast.error("The folder list couldn't be loaded — try refresh in a moment.");
      return;
    }
    const data: VaultTree = await res.json();
    const list = data.folders ?? [];
    setFolders(list);

    // A folder that disappeared from the tree has its cached documents dropped
    // too — the rest stay put; nothing here re-fetches an open folder just
    // because the reader glanced back at the tab.
    const names = new Set(list.map((f) => f.name));
    for (const name of Object.keys(docsRef.current)) {
      if (!names.has(name)) delete docsRef.current[name];
    }
    docsRef.current = { ...docsRef.current };
    setDocs(docsRef.current);

    // An entry in a folder that hasn't been fetched is kept: not knowing its
    // documents is not evidence that the file is gone, same rule the heavy
    // refresh below uses.
    const stillExists = (e: { folder: string; id: string; kind: DocKind }) => {
      if (!names.has(e.folder)) return false;
      const d = docsRef.current[e.folder];
      if (!d) return true;
      const inList = docsOfKind(d, e.kind);
      return inList.some((l) => l.id === e.id);
    };
    setRecent(pruneRecent(stillExists));
    setFavorites(pruneFavorites(stillExists));

    // Folder names alone can't show a lesson renamed, edited or deleted
    // elsewhere — that lives inside a folder this pass never re-reads, so an
    // open folder kept drawing stale titles until someone pressed refresh.
    // Each folder's stamp moves when any of its documents does, so re-fetching
    // only the open folders whose stamp changed costs nothing on the ordinary
    // alt-tab where nothing moved. A folder opened after this ran isn't in
    // `stamps` yet; it fetched its documents when it opened.
    const changed = list.filter(
      (f) => docsRef.current[f.name] && stamps.current.get(f.name) !== f.stamp
    );
    for (const f of list) stamps.current.set(f.name, f.stamp);
    for (const name of stamps.current.keys()) {
      if (!names.has(name)) stamps.current.delete(name);
    }
    await Promise.all(changed.map((f) => fetchDocs(f.name)));
  }, [fetchDocs, toast]);

  // The expensive pass: folder names, every already-open folder's documents
  // re-fetched, and the reader's arrangement of them. Reserved for moments a stale doc list is
  // actually likely — first load, the refresh button, and a finished
  // generation run — never for a routine tab switch.
  const refreshTree = useCallback(async () => {
    await refreshFolderNames();
    const cached = Object.keys(docsRef.current);
    await Promise.all(cached.map(fetchDocs));
    refreshSidebar();
  }, [refreshFolderNames, fetchDocs, refreshSidebar]);

  // Re-chunk documents whose search index is stale. Off the tree's critical
  // path on purpose (see app/api/tree/route.ts): the sidebar draws first, and
  // this re-reads it only when it actually changed something.
  const sync = useCallback(async () => {
    try {
      const res = await fetch("/api/tree", { method: "POST" });
      if (!res.ok) return;
      const data = await res.json();
      if (data.reindexed > 0) refreshTree();
    } catch {
      // Best effort — a stale search index is not worth interrupting anyone.
    }
  }, [refreshTree]);

  // The document on screen, held so it can be filed under "Recent" when the
  // reader leaves it. A ref, not state: it must not trigger a render, and the
  // unload handler below has to read the latest value without re-subscribing.
  const openDoc = useRef<{ ref: LessonRef; title: string } | null>(null);

  const refKey = (r: { kind: string; folder: string; id: string }) =>
    `${r.kind}:${r.folder}:${r.id}`;

  // Recent means "finished with", not "opened": an entry is written when the
  // open document is replaced or closed, so the file being read is never also
  // listed as history. The title comes from the tree, which is why this runs on
  // selection change rather than inside onSelect.
  useEffect(() => {
    const next = selected && currentTitle ? { ref: selected, title: currentTitle } : null;
    const open = openDoc.current;
    if ((open && next && refKey(open.ref) === refKey(next.ref)) || (!open && !next)) return;
    if (open) setRecent(pushRecent(open.ref, open.title));
    openDoc.current = next;
  }, [selected, currentTitle]);

  // Closing the window or tab is also leaving the document. `pagehide` fires in
  // cases `beforeunload` misses (a mobile background, a back-forward cache), and
  // only the localStorage write matters here — the component is going away, so
  // there is nothing to re-render.
  useEffect(() => {
    const flush = () => {
      if (openDoc.current) {
        pushRecent(openDoc.current.ref, openDoc.current.title);
        openDoc.current = null;
      }
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  // localStorage is not readable during render (no server equivalent), so the
  // first paint has no favourites and this fills them in after mount.
  useEffect(() => {
    setFavorites(readFavorites());
  }, []);

  const onToggleFavorite = useCallback(
    (ref: LessonRef, title: string) => setFavorites(toggleFavorite(ref, title)),
    []
  );

  useEffect(() => {
    if (window.matchMedia("(min-width: 1024px)").matches) setSidebarOpen(true);
  }, []);

  // On a narrow screen the drawer covers the document it just opened, so it
  // closes with the selection; a static sidebar stays put. Picking a document is
  // also how the reader dismisses the account editor.
  const onSelect = useCallback(
    (ref: LessonRef) => {
      setSelected(ref);
      setOverlay(null);
      // A search hit or a Recent row can name a folder that was never opened;
      // its documents are what give this one a title for the Recent list.
      openFolder(ref.folder);
      if (!window.matchMedia("(min-width: 1024px)").matches) setSidebarOpen(false);
    },
    [openFolder]
  );

  // Both overlays are opened from the sidebar, which on a narrow screen is
  // covering the column they render into.
  const openOverlay = useCallback(
    (next: Overlay | null) => {
      setOverlay(next);
      if (!window.matchMedia("(min-width: 1024px)").matches) setSidebarOpen(false);
    },
    []
  );

  // Membership test the tree rows use, precomputed once per render.
  const favoriteKeys = new Set(favorites.map((f) => `${f.kind}:${f.folder}:${f.id}`));

  // The button is the deliberate full pass: re-read the tree *and* run the
  // reindex. Window focus only re-reads, since that fires constantly.
  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshTree();
      await sync();
    } finally {
      setRefreshing(false);
    }
  }, [refreshTree, sync]);

  // The tree first, then the housekeeping pass behind it. Ordered, not
  // parallel: a reindex that finds nothing stale — the usual case — must not
  // make the reader wait for the folder list it was already entitled to.
  useEffect(() => {
    refreshTree().then(sync);
  }, [refreshTree, sync]);

  // A finished run has already saved its document (and its search chunks) to
  // Supabase; the tree only has to be re-read to show it. The dialog used to
  // trigger this, which meant closing it lost the refresh — the job itself
  // announces completion now, wherever the reader happens to be.
  useEffect(() => {
    if (completedTick) refreshTree();
  }, [completedTick, refreshTree]);

  // Generating runs the local Claude Code CLI, so a signed-out session is a
  // dead end the user should see before they upload a file, not after a run
  // burns a few minutes and fails.
  const refreshAuth = useCallback(async () => {
    try {
      const res = await fetch("/api/auth");
      if (!res.ok) {
        setSignedIn(false);
        return;
      }
      const data = await res.json();
      setSignedIn(data.loggedIn);
      setCliInstalled(data.installed);
    } catch {
      setSignedIn(false);
    }
  }, []);

  useEffect(() => {
    refreshAuth();
  }, [refreshAuth]);

  // Lessons and quizzes are written to the vault by Claude Code (/lect, /quiz)
  // outside this app, so the folder list can go stale while the window is in
  // the background. Re-check when the user returns to the window (or the tab
  // becomes visible) so a just-added folder shows up without a manual reload —
  // the cheap check only, not a re-fetch of every open folder's documents.
  //
  // `focus` and `visibilitychange` both fire on an ordinary tab switch, so
  // without a guard one alt-tab would check twice. `lastRun` coalesces that and
  // also caps how often an idle tab left in the background can trigger a
  // request at all — a reader alt-tabbing every few seconds should not cost a
  // request every few seconds.
  const lastAutoRefresh = useRef(0);
  useEffect(() => {
    const MIN_INTERVAL_MS = 15_000;
    const maybeRefresh = () => {
      const now = Date.now();
      if (now - lastAutoRefresh.current < MIN_INTERVAL_MS) return;
      lastAutoRefresh.current = now;
      refreshFolderNames(true);
    };
    const onFocus = () => maybeRefresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") maybeRefresh();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshFolderNames]);

  // `/vault?folder=<slug>` is where a joined invite link, Discover and a
  // profile send the reader: open that folder's first note once the tree
  // lists it. Runs once; the parameter is dropped so a reload doesn't repeat it.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (deepLinked.current || !folders) return;
    const slug = new URLSearchParams(window.location.search).get("folder");
    if (!slug) {
      deepLinked.current = true;
      return;
    }
    // A folder joined a moment ago may only appear on the next tree read.
    if (!folders.some((f) => f.name === slug)) return;
    deepLinked.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    (async () => {
      await fetchDocs(slug);
      const d = docsRef.current[slug];
      const lesson = d?.lessons[0];
      const quiz = d?.quizzes[0];
      if (lesson) onSelect({ folder: slug, id: lesson.id, kind: "lesson" });
      else if (quiz) onSelect({ folder: slug, id: quiz.id, kind: "quiz" });
    })();
  }, [folders, fetchDocs, onSelect]);

  // Onboarding. The RPC runs once per account and answers 0 ever after, so
  // this is safe on every mount and needs no client-side memory. A first run
  // puts a new account into the featured folders; the tree re-reads so they
  // are there without a refresh, and one toast says where they came from.
  useEffect(() => {
    fetch("/api/collab/me/onboard", { method: "POST" })
      .then((r) => (r.ok ? r.json() : { joined: 0 }))
      .then(({ joined }: { joined: number }) => {
        if (!joined) return;
        refreshTree();
        toast.success(
          `Added ${joined} featured course${joined === 1 ? "" : "s"} to your vault. Leave any from its folder settings.`
        );
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    // The provider wraps the whole shell rather than sitting in the layout: it
    // owns the one copy of the pending list that both the sidebar's bell and
    // the panel read, and answering an item can add a folder to the tree —
    // which is `refreshTree`, and only exists in here.
    <NotificationsProvider onChanged={refreshTree}>
    <div className="flex h-dvh overflow-hidden">
      {sidebarOpen && (
        <div
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-backdrop bg-black/50 lg:hidden"
          aria-hidden
        />
      )}

      {/* One fixed width, wide enough for the names it holds. It never reflows
          with its contents: a sidebar that resizes as rows open or hover is
          the reader jumping sideways for no reason. Long names wrap instead. */}
      <aside
        id="sidebar"
        className={`fixed inset-y-0 left-0 z-sidebar flex w-[18.5rem] max-w-[85vw] shrink-0 flex-col border-r border-cover-line bg-chrome transition-[transform,visibility] duration-200 lg:static lg:z-auto lg:max-w-none lg:visible lg:translate-x-0 ${
          sidebarOpen ? "visible translate-x-0" : "invisible -translate-x-full lg:hidden"
        }`}
      >
        <div className="flex h-[52px] items-center justify-between px-4">
          <span className="flex items-center gap-2 text-base font-bold tracking-tight text-ink">
            <BrandMark className="h-[18px] w-[15px]" />
            Notecom
          </span>
          {/* Brand and the control that closes this panel. Nothing else: the
              destinations moved to the nav group below, and the app-level
              chrome (theme, refresh) to the foot. A window header is not a
              place to file four unrelated things because there was room. */}
          <div className="flex items-center gap-0.5">
            <button
              onClick={() => setSidebarOpen(false)}
              title="Hide sidebar"
              aria-label="Hide sidebar"
              aria-controls="sidebar"
              aria-expanded={sidebarOpen}
              className="ui-icon-btn h-7 w-7"
            >
              <SidebarIcon className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="px-3">
          {/* The field is the wrapper, so the whole box takes the focus ring
              rather than the bare input inside it. */}
          <div className="ui-field flex items-center gap-2 border-cover-line px-2.5 py-1.5 focus-within:border-accent focus-within:ring-2 focus-within:ring-accent/20">
            <SearchIcon className="h-3.5 w-3.5 shrink-0 text-muted" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") setSubmittedQuery(query.trim());
              }}
              placeholder="Search notes"
              aria-label="Search notes (press Enter)"
              className="w-full bg-transparent text-sm text-ink outline-none placeholder:text-muted"
            />
            {query && (
              <button
                onClick={() => {
                  setQuery("");
                  setSubmittedQuery("");
                }}
                title="Clear search"
                aria-label="Clear search"
                className="ui-icon-btn h-5 w-5"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Where the reader goes, as opposed to what they do. Labelled, and
            present whether or not anything is pending — a destination that
            only appears once it has contents is one nobody can find. */}
        <SidebarNav
          active={
            overlay?.kind === "notifications" ||
            overlay?.kind === "discover" ||
            overlay?.kind === "people"
              ? overlay.kind
              : !overlay && !selected
                ? "home"
                : null
          }
          onOpen={(kind) => {
            if (kind === "home") {
              setSelected(null);
              openOverlay(null);
            } else {
              openOverlay({ kind });
            }
          }}
        />

        {/* Generation runs in the background, so this row is what a closed
            dialog leaves behind: proof the run is alive, and the way back into
            its log. Renders nothing when nothing is running. */}
        <GenerateJobList
          onOpen={(jobId) => {
            const job = generateJobs.find((j) => j.id === jobId);
            if (job?.kind !== "sheet") {
              setShowGenerate(jobId);
              return;
            }
            // A sheet with anything saved opens as its pages (its steps show
            // there too); one with nothing saved yet, as its log.
            const sheetId = job.saved?.id ?? (job.edit?.docKey || undefined);
            if (sheetId) onSelect({ folder: job.folder, id: sheetId, kind: "sheet" });
            else setShowSheet(jobId);
          }}
          folderNames={folderNames}
        />

        {!query.trim() && (
          <FavoriteFiles
            entries={favorites}
            selected={selected}
            onSelect={onSelect}
            onToggle={onToggleFavorite}
            folderNames={folderNames}
          />
        )}

        {/* Folders takes whatever height is left; Recent sits under it at a
            fixed height — exactly the eight rows its history is capped at
            (h-56 = 8 × 1.75rem), so it neither grows with the list nor leaves a
            gap when the list is short. A long file name truncates inside its
            row rather than widening it, which is what keeps the fixed-width
            sidebar from scrolling sideways. While a search is running the
            results take the whole area, since Recent is hidden then anyway. */}
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex items-center justify-between px-4 pb-1.5 pt-3">
              <span className="ui-section-title">
                {query.trim() ? "Results" : "Folders"}
              </span>
              {!query.trim() && (
                <div className="flex items-center gap-0.5">
                  {/* Generate and Cheatsheet work everywhere: with Claude
                      Code on this computer, or a web service and the reader's
                      own key. */}
                  <button
                    onClick={() => setShowGenerate(true)}
                    title="Generate from a file"
                    aria-label="Generate a lesson or quiz from a file"
                    className="ui-icon-btn h-6 w-6"
                  >
                    <UploadIcon className="h-3.5 w-3.5" />
                  </button>
                  {cliInstalled && signedIn === false && (
                    <button
                      onClick={() => setShowSignIn(true)}
                      title="Claude Code is signed out"
                      className="ui-btn ui-btn-xs font-semibold text-warn hover:bg-warn/10 focus-visible:ring-warn/60"
                    >
                      Sign in
                    </button>
                  )}
                  {!(cliInstalled && signedIn === false) && (
                    <button
                      onClick={() => setShowSheet(true)}
                      title="Make a cheatsheet"
                      aria-label="Make a cheatsheet"
                      className="ui-icon-btn h-6 w-6"
                    >
                      <SheetIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                  {/* Only what acts on folders lives here. Discover and
                      People moved to the nav group: they are destinations, and
                      filing them under a "Folders" heading claimed a
                      relationship to the tree that neither of them has. */}
                  <button
                    onClick={() => setShowNewFolder(true)}
                    title="New folder"
                    aria-label="New folder"
                    className="ui-icon-btn h-6 w-6"
                  >
                    <PlusIcon className="h-4 w-4" />
                  </button>
                </div>
              )}
            </div>

            <div className="ui-scroll flex-1 px-2 pb-2">
              {query.trim() ? (
                <SearchResults query={submittedQuery} onSelect={onSelect} folderNames={folderNames} />
              ) : (
                <FileTree
                  folders={folders}
                  docs={docs}
                  selected={selected}
                  sidebar={sidebar}
                  favorites={favoriteKeys}
                  onSelect={onSelect}
                  onOpen={openFolder}
                  onToggleFavorite={onToggleFavorite}
                  onChanged={refreshTree}
                  onSidebarChanged={refreshSidebar}
                  onManage={(slug) => openOverlay({ kind: "manage", slug })}
                />
              )}
            </div>
          </div>

          {!query.trim() && (
            // Hidden outright below 600px of viewport height (landscape phone).
            // Recent is history, not navigation: when the column cannot hold
            // both, the folder tree wins. It previously kept its fixed 224px
            // and squeezed the tree — the only flex-1 child — to zero, so the
            // sections overlapped and no folder was reachable at all.
            <div className="flex min-h-0 shrink flex-col border-t border-cover-line pb-2 [@media(max-height:600px)]:hidden">
              <span className="px-4 pb-1.5 pt-3 ui-section-title">
                Recent
              </span>
              {/* h-56 (14rem) is exactly the eight rows recent.ts caps the list
                  at — 8 × 1.75rem, a row being text-sm's 1.25rem line plus py-1.
                  No padding inside the box, or it would eat a row. Still
                  scrollable, so a longer list left in localStorage by an older
                  build stays reachable rather than clipped; and while the list
                  is empty the box collapses instead of holding open eight rows
                  of blank space. */}
              {/* `max-h-[28vh]` is the give: 224px is right on a laptop and
                  more than half the column on a short one. */}
              <div className={`px-2 ${recent.length ? "ui-scroll max-h-[min(14rem,28vh)]" : ""}`}>
                <RecentFiles
                  entries={recent}
                  selected={selected}
                  onSelect={onSelect}
                  folderNames={folderNames}
                />
              </div>
            </div>
          )}
        </div>

        {/* Sidebar foot: who is signed in, then the app-level chrome. Theme
            and refresh live here rather than in the header because they belong
            to the app, not to the folder list they used to sit above — and
            because this row renders even on a build with no collaboration,
            where AccountControl itself renders nothing. */}
        <div className="flex items-center gap-1.5 border-t border-cover-line px-2 py-2">
          <AccountControl
            onOpenProfile={() => openOverlay({ kind: "profile" })}
            active={overlay?.kind === "profile"}
          />
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <button
              onClick={handleRefresh}
              disabled={refreshing}
              title="Refresh"
              aria-label="Refresh"
              className="ui-icon-btn h-7 w-7"
            >
              <RefreshIcon className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} />
            </button>
            <ThemeToggle />
          </div>
        </div>
      </aside>

      {/* `tabIndex={-1}` so the skip link actually moves focus here rather
          than only moving the sequential-focus start point. `scroll-pt-12`
          clears the sticky bar for every anchor jump in the column — the
          search-hit scroll used to land under it, since removing the old
          `pt-12` also removed its accidental clearance. */}
      <main
        id="main"
        tabIndex={-1}
        className="ui-scroll relative flex-1 scroll-pt-14 bg-paper bg-wash bg-no-repeat outline-none"
      >
        {/* The column's own header. It replaced a button that floated over the
            document and the permanent `pt-12` every page carried to dodge it.
            Named only when a document is open: the panels below render their
            own PanelHeader h1, and repeating it here would show every panel's
            title twice. */}
        <ContentTopBar
          sidebarOpen={sidebarOpen}
          onToggleSidebar={() => setSidebarOpen((v) => !v)}
          folder={selected && !overlay ? (folderNames[selected.folder] ?? selected.folder) : null}
          title={selected && !overlay ? currentTitle : null}
        />

        {/* The account editor and the sharing console live here rather than at
            /account and /vault/[folder]/manage: the reader keeps their place,
            and closing either returns to the same document. Keyed by slug so
            switching folders remounts the console instead of showing the
            previous folder's state while the new one loads. */}
        {overlay?.kind === "profile" ? (
          <AccountPanel
            onClose={() => setOverlay(null)}
            onOpenPeople={() => openOverlay({ kind: "people" })}
          />
        ) : overlay?.kind === "discover" ? (
          <DiscoverPanel
            onClose={() => setOverlay(null)}
            // Joining a folder adds it to the reader's tree; the sidebar behind
            // this panel should already show it when they close it.
            onJoined={refreshTree}
          />
        ) : overlay?.kind === "people" ? (
          <PeoplePanel onClose={() => setOverlay(null)} />
        ) : overlay?.kind === "user" ? (
          <ProfilePanel
            key={overlay.username}
            username={overlay.username}
            onClose={() => setOverlay(null)}
            onJoined={refreshTree}
          />
        ) : overlay?.kind === "notifications" ? (
          <NotificationsPanel
            onClose={() => setOverlay(null)}
            onOpenDiscover={() => openOverlay({ kind: "discover" })}
          />
        ) : overlay?.kind === "manage" ? (
          <FolderManagePanel
            key={overlay.slug}
            slug={overlay.slug}
            onClose={() => setOverlay(null)}
            onDeleted={() => {
              setOverlay(null);
              // The deleted folder may be holding the open document.
              if (selected?.folder === overlay.slug) setSelected(null);
              refreshTree();
            }}
          />
        ) : selected?.kind === "sheet" ? (
          <SheetView
            key={`${selected.folder}/${selected.id}`}
            folder={selected.folder}
            id={selected.id}
            folderName={folderNames[selected.folder] ?? selected.folder.replace(/-/g, " ")}
            onShowLog={(jobId) => setShowSheet(jobId)}
          />
        ) : selected ? (
          <LessonViewer lesson={selected} />
        ) : (
          // Nothing open is Home: the feed, not an instruction to pick a lesson.
          <FeedPanel
            onSelect={onSelect}
            onOpenProfile={(username) => openOverlay({ kind: "user", username })}
          />
        )}
      </main>

      {showNewFolder && (
        <NewFolderModal
          onClose={() => setShowNewFolder(false)}
          onCreated={refreshTree}
        />
      )}

      {showGenerate && (
        <GenerateModal
          folders={folders ?? []}
          cli={{ installed: cliInstalled, signedIn }}
          watchJobId={typeof showGenerate === "string" ? showGenerate : undefined}
          onClose={() => setShowGenerate(false)}
          onSignIn={() => {
            setShowGenerate(false);
            setShowSignIn(true);
          }}
        />
      )}

      {showSheet && (
        <CheatsheetModal
          folders={folders ?? []}
          cli={{ installed: cliInstalled, signedIn }}
          watchJobId={typeof showSheet === "string" ? showSheet : undefined}
          onClose={() => setShowSheet(false)}
          onSignIn={() => {
            setShowSheet(false);
            setShowSignIn(true);
          }}
          onOpenSheet={(ref) => {
            setShowSheet(false);
            onSelect({ ...ref, kind: "sheet" });
          }}
        />
      )}

      {showSignIn && (
        <SignInModal
          onClose={() => {
            setShowSignIn(false);
            // The user may have signed in from a terminal meanwhile; re-check
            // rather than trusting the modal's own outcome.
            refreshAuth();
          }}
          onSignedIn={refreshAuth}
        />
      )}
    </div>
    </NotificationsProvider>
  );
}
