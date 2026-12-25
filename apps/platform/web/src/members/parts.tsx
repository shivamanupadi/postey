/** Small pieces shared by the Members list and a person's panel. */
import type { ReactElement } from 'react';
import { Tag } from '@/lib/ui';
import { statusOf, type MemberRow } from './model';

export const RoleTag = ({ role }: { role: MemberRow['role'] }): ReactElement => (
  <Tag>{role === 'admin' ? 'Admin' : 'Member'}</Tag>
);

export function MemberStatus({ m }: { m: MemberRow }): ReactElement {
  const { label, tone } = statusOf(m);
  return <Tag tone={tone}>{label}</Tag>;
}
