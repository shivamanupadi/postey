/** Where the inbox used to live; links and bookmarks still arrive here. */
import { createFileRoute, redirect } from '@tanstack/react-router';

interface OldSearch {
  addr?: string;
  msg?: string;
  new?: boolean;
  domain?: string;
}

export const Route = createFileRoute('/inbox')({
  validateSearch: (s: Record<string, unknown>): OldSearch => ({
    ...(typeof s.addr === 'string' ? { addr: s.addr } : {}),
    ...(typeof s.msg === 'string' ? { msg: s.msg } : {}),
    ...(s.new ? { new: true } : {}),
    ...(typeof s.domain === 'string' ? { domain: s.domain } : {}),
  }),
  beforeLoad: ({ search }) => {
    if (search.new) {
      throw redirect({
        to: '/mailboxes',
        search: { new: true, ...(search.domain ? { domain: search.domain } : {}) },
        replace: true,
      });
    }
    throw redirect({
      to: '/mail/$folder',
      params: { folder: 'inbox' },
      search: {
        ...(search.addr ? { box: search.addr } : {}),
        ...(search.msg ? { open: search.msg } : {}),
      },
      replace: true,
    });
  },
});
