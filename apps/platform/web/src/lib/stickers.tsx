import type { ReactElement } from 'react';
import {
  Ban,
  ChartColumn,
  Globe,
  Inbox,
  KeyRound,
  LayoutTemplate,
  List,
  Plug,
  UserRound,
  UsersRound,
  Webhook,
  type LucideIcon,
} from 'lucide-react';

/** The icon each part of Postey goes by, in the sidebar and on its page. */
export const ICONS = {
  domains: Globe,
  members: UsersRound,
  overview: ChartColumn,
  emails: List,
  templates: LayoutTemplate,
  suppressions: Ban,
  inbox: Inbox,
  key: KeyRound,
  webhooks: Webhook,
  mcp: Plug,
  avatar: UserRound,
} satisfies Record<string, LucideIcon>;

export type StickerName = keyof typeof ICONS;

export function Sticker({
  name,
  className,
}: {
  name: StickerName;
  className?: string;
}): ReactElement {
  const Icon = ICONS[name];
  return <Icon aria-hidden className={className} />;
}
