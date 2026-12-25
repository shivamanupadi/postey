import { createFileRoute, redirect } from '@tanstack/react-router';

/* The mailbox is home, for admins and members alike. A new instance shows
 * what to set up there first. */
export const Route = createFileRoute('/')({
  beforeLoad: () => {
    throw redirect({ to: '/mail/$folder', params: { folder: 'inbox' } });
  },
});
