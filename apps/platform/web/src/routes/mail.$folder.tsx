/** The mailbox: a folder (or search results), and the open conversation. */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Confirm, isLayerOpen, toast } from '@/lib/ui';
import { BoxPicker, boxName } from '@/mail/box-picker';
import { openDraftById } from '@/mail/compose-state';
import { MailList, type RowActions } from '@/mail/list';
import {
  countOf,
  deleteForGood,
  file,
  FOLDER_NAMES,
  savePrefs,
  threadQuery,
  useCounts,
  useItems,
  useList,
  useMyBoxes,
  usePrefs,
  type Action,
  type Item,
  type Tab,
  type ThreadItem,
} from '@/mail/model';
import { ThreadView, type Ask } from '@/mail/thread';
import { Today, useSetup, Welcome } from '@/mail/today';
import { WhenMenu } from '@/mail/when';
import { newEmail, setBox } from '@/mail/actions';

interface MailSearch {
  box?: string;
  q?: string;
  tab?: Tab;
  open?: string;
}

export const Route = createFileRoute('/mail/$folder')({
  validateSearch: (s: Record<string, unknown>): MailSearch => ({
    ...(typeof s.box === 'string' && s.box ? { box: s.box } : {}),
    // The router reads ?q=2291 as a number.
    ...(s.q !== undefined && String(s.q) ? { q: String(s.q) } : {}),
    ...(s.tab === 'unread' || s.tab === 'files' ? { tab: s.tab } : {}),
    ...(typeof s.open === 'string' ? { open: s.open } : {}),
  }),
  component: MailPage,
});

/** Room for the list and an email side by side. */
const wide = window.matchMedia('(min-width: 1121px)');
function useWide(): boolean {
  const [is, set] = useState(wide.matches);
  useEffect(() => {
    const on = (): void => set(wide.matches);
    wide.addEventListener('change', on);
    return () => wide.removeEventListener('change', on);
  }, []);
  return is;
}

function MailPage(): ReactElement {
  const { folder: asked } = Route.useParams();
  const { box = '', q = '', tab = 'all', open } = Route.useSearch();
  const folder = asked in FOLDER_NAMES ? asked : 'inbox';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const boxes = useMyBoxes();
  const prefs = usePrefs().data;
  const roomy = useWide();
  const split = (prefs?.layout ?? 'split') === 'split';
  const query = useList({ folder, box, q, tab });
  const items = useItems(query.data);
  const setup = useSetup();
  const counts = useCounts().data;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [ask, setAsk] = useState<(Ask & { id: string }) | null>(null);
  const [snooze, setSnooze] = useState<{ ids: string[]; anchor: HTMLElement } | null>(null);
  const [picking, setPicking] = useState<HTMLElement | null>(null);
  const [deleting, setDeleting] = useState<{ ids: string[] } | { empty: 'trash' | 'spam' } | null>(
    null
  );
  useEffect(() => setBox(box), [box]);
  // Another list: nothing stays picked that can't be seen.
  useEffect(() => setTicked(new Set()), [folder, box, q, tab]);
  useEffect(() => {
    const n = countOf(counts, boxes, '', 'inbox');
    document.title = `${n ? `(${n}) ` : ''}${q ? 'Search' : FOLDER_NAMES[folder]} · Postey`;
    return () => {
      document.title = 'Postey';
    };
  }, [counts, boxes, folder, q]);

  const go = useCallback(
    (change: Partial<MailSearch>, replace = false): void =>
      void navigate({
        to: '/mail/$folder',
        params: { folder },
        search: (old: MailSearch) => {
          const next = { ...old, ...change };
          return Object.fromEntries(
            Object.entries(next).filter(([k, v]) => v && !(k === 'tab' && v === 'all'))
          );
        },
        replace,
      }),
    [navigate, folder]
  );

  /* ── opening and filing ── */

  const state = useRef({ items, open, split, roomy, ticked });
  state.current = { items, open, split, roomy, ticked };

  const show = useCallback(
    (id: string | undefined, replace = false) => {
      // Stepping through a list side by side shouldn't fill the Back button.
      go({ open: id }, replace || Boolean(state.current.open && state.current.split && id));
    },
    [go]
  );
  const openItem = useCallback(
    (r: Item): void => {
      if (r.kind === 'draft') void openDraftById(r.id);
      else show(r.kind === 'scheduled' ? r.thread_id : r.id);
    },
    [show]
  );

  /** The open conversation just left this list: what to show instead. */
  const moveOn = useCallback(
    (gone: string[]): void => {
      const s = state.current;
      if (!s.open || !gone.includes(s.open)) return;
      const at = s.items.findIndex((r) => r.id === s.open);
      const left = s.items.filter((r) => r.kind === 'thread' && !gone.includes(r.id));
      const next =
        s.split && s.roomy && at >= 0
          ? (left.find((r) => s.items.indexOf(r) > at) ?? left.at(-1))
          : undefined;
      show(next?.id, true);
    },
    [show]
  );
  const act = useCallback(
    (ids: string[], action: Action | 'delete', anchor?: HTMLElement): void => {
      if (ids.length === 0) return;
      if (action === 'delete') return setDeleting({ ids });
      if (action === 'snooze') {
        const at =
          anchor ??
          document.querySelector<HTMLElement>('.t-bar .k-btn[title^="Snooze"]') ??
          document.querySelector<HTMLElement>('.m-title') ??
          document.body;
        return setSnooze({ ids, anchor: at });
      }
      const leaves = ['archive', 'trash', 'spam', 'inbox'].includes(action);
      if (leaves) moveOn(ids);
      if (action === 'unread' && state.current.open && ids.includes(state.current.open)) {
        show(undefined, true); // or it would be marked read again right away
      }
      if (leaves || state.current.ticked.size) setTicked(new Set());
      void file(qc, ids, action);
    },
    [qc, moveOn, show]
  );

  const anchorId = useRef<string | null>(null);
  const actions = useMemo((): RowActions => {
    let hover: number | undefined;
    return {
      open: openItem,
      // Resting on a row loads it, so opening it is instant.
      peek: (r) => {
        window.clearTimeout(hover);
        if (r.kind !== 'thread') return;
        hover = window.setTimeout(() => void qc.prefetchQuery(threadQuery(r.id)), 70);
      },
      act,
      tick: (r, on, range) => {
        const rows = state.current.items;
        const from = range ? rows.findIndex((x) => x.id === anchorId.current) : -1;
        const to = rows.findIndex((x) => x.id === r.id);
        anchorId.current = r.id;
        const ids =
          from >= 0
            ? rows.slice(Math.min(from, to), Math.max(from, to) + 1).map((x) => x.id)
            : [r.id];
        setTicked((was) => {
          const next = new Set(was);
          for (const id of ids)
            if (on) next.add(id);
            else next.delete(id);
          return next;
        });
      },
    };
  }, [qc, act, openItem]);

  // The conversations next to the open one are ready before J or K.
  useEffect(() => {
    if (!open) return;
    const at = items.findIndex((r) => r.id === open);
    if (at < 0) return;
    const t = window.setTimeout(() => {
      for (const r of [items[at + 1], items[at - 1]]) {
        if (r?.kind === 'thread') void qc.prefetchQuery(threadQuery(r.id));
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [open, items, qc]);

  /* ── shortcuts ── */

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = e.target as HTMLElement;
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || isLayerOpen()) return;
      if (el.closest('input:not([type=checkbox]), textarea, select, [contenteditable="true"]'))
        return;
      const s = state.current;
      const current = s.items.find((r) => r.id === s.open);
      const ids = s.ticked.size ? [...s.ticked] : s.open ? [s.open] : [];
      const row = (current ?? s.items.find((r) => ids.includes(r.id))) as ThreadItem | undefined;
      const step = (by: number): void => {
        const at = s.items.findIndex((r) => r.id === s.open);
        const next = s.items[at < 0 ? 0 : at + by];
        if (next && next.kind !== 'draft') openItem(next);
      };
      const answer = (mode: Ask['mode']) => (): void => {
        if (s.open) setAsk({ id: s.open, mode, n: Date.now() });
      };
      const inBin = row?.folder === 'trash';
      const keys: Record<string, (() => void) | undefined> = {
        j: () => step(1),
        k: () => step(-1),
        '/': () => {
          if (!s.split && s.open) show(undefined);
          window.setTimeout(() => document.getElementById('mail-search')?.focus(), 30);
        },
        r: answer('reply'),
        a: answer('reply_all'),
        f: answer('forward'),
        e: () => act(ids, 'archive'),
        '#': () => act(ids, inBin ? 'delete' : 'trash'),
        Delete: () => act(ids, inBin ? 'delete' : 'trash'),
        '!': () => act(ids, 'spam'),
        s: () => act(ids, row?.starred ? 'unstar' : 'star'),
        u: () => act(ids, 'unread'),
        b: () => act(ids, 'snooze'),
        x: () => current && actions.tick(current, !s.ticked.has(current.id), false),
        Escape: () => (s.ticked.size ? setTicked(new Set()) : s.open ? show(undefined) : undefined),
      };
      const run = keys[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [act, actions, openItem, show]);

  /* ── the page ── */

  const fresh = setup && folder === 'inbox' && !q && tab === 'all' && items.length === 0;
  const welcome = setup && <Welcome done={setup} onNew={() => newEmail(qc)} />;
  const reading = open ? (
    <ThreadView
      key={open}
      id={open}
      ask={ask?.id === open ? ask : null}
      onBack={() => show(undefined)}
      onAct={(action, anchor) => act([open], action, anchor)}
    />
  ) : null;
  const list = (
    <MailList
      folder={folder}
      q={q}
      tab={tab}
      boxName={boxName(box, boxes)}
      items={items}
      loading={query.isPending}
      error={query.error}
      more={query.hasNextPage}
      loadingMore={query.isFetchingNextPage}
      onMore={() => !query.isFetchingNextPage && void query.fetchNextPage()}
      onRetry={() => void query.refetch()}
      refreshing={query.isRefetching}
      selected={open}
      split={split}
      narrow={!roomy}
      ticked={ticked}
      actions={actions}
      onSearch={(v) => go({ q: v || undefined, tab: undefined, open: undefined }, Boolean(q))}
      onTab={(t) => go({ tab: t, open: undefined }, true)}
      onTickAll={(on) =>
        setTicked(new Set(on ? items.filter((r) => r.kind === 'thread').map((r) => r.id) : []))
      }
      onLayout={() =>
        void savePrefs(qc, { layout: split ? 'list' : 'split' }).catch((err: Error) =>
          toast({ text: err.message, tone: 'bad' })
        )
      }
      onPickBox={setPicking}
      onEmptyBin={() => setDeleting({ empty: folder as 'trash' | 'spam' })}
      welcome={fresh && (!split || !roomy) ? welcome : undefined}
    />
  );
  const anchorRef = { current: snooze?.anchor ?? null };
  const pickRef = { current: picking };
  const n = deleting && 'ids' in deleting ? deleting.ids.length : 0;

  return (
    <div className="mail" data-split={split ? '' : undefined} data-open={open ? '' : undefined}>
      {(split || !open) && list}
      {split
        ? (reading ??
          (roomy &&
            (fresh ? (
              welcome
            ) : (
              <Today
                box={box}
                onNew={() => newEmail(qc)}
                onOpen={(r, where) =>
                  void navigate({
                    to: '/mail/$folder',
                    params: { folder: where ?? 'inbox' },
                    search: {
                      ...(box ? { box } : {}),
                      open: r.kind === 'scheduled' ? r.thread_id : r.id,
                    },
                  })
                }
              />
            ))))
        : reading}
      {snooze && (
        <WhenMenu
          anchor={anchorRef}
          title="Bring it back"
          onClose={() => setSnooze(null)}
          onPick={(until) => {
            moveOn(snooze.ids);
            setTicked(new Set());
            void file(qc, snooze.ids, 'snooze', { until });
          }}
        />
      )}
      {picking && (
        <BoxPicker
          anchor={pickRef}
          box={box}
          onClose={() => setPicking(null)}
          onPick={(b) => go({ box: b || undefined, open: undefined })}
        />
      )}
      {deleting && (
        <Confirm
          title={
            'empty' in deleting
              ? deleting.empty === 'trash'
                ? 'Empty Trash?'
                : 'Delete everything in Spam?'
              : n > 1
                ? `Delete ${n} emails for good?`
                : 'Delete this email for good?'
          }
          sub="This can’t be undone."
          confirmLabel="Delete for good"
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const what = deleting;
            setDeleting(null);
            setTicked(new Set());
            if ('ids' in what) moveOn(what.ids);
            else show(undefined, true);
            void deleteForGood(
              qc,
              'ids' in what ? what : { ...what, ...(box ? { box } : {}) }
            ).catch((err: Error) => toast({ text: err.message, tone: 'bad' }));
          }}
        />
      )}
    </div>
  );
}
