/** Picking a moment: when a snoozed email comes back, or when one sends. */
import { useState, type ReactElement, type RefObject } from 'react';
import { Clock } from 'lucide-react';
import { Button, Input, MenuList, Popover } from '@/lib/ui';

const at = (days: number, hour: number): number => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.setHours(hour, 0, 0, 0);
};
const say = (ms: number, today = false): string => {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return today ? time : `${d.toLocaleDateString([], { weekday: 'short' })}, ${time}`;
};

function choices(): { label: string; at: number; hint: string }[] {
  const now = new Date();
  const monday = (8 - now.getDay()) % 7 || 7;
  return [
    ...(now.getHours() < 17 ? [{ label: 'Later today', at: at(0, 18), today: true }] : []),
    { label: 'Tomorrow morning', at: at(1, 8), today: false },
    { label: 'Tomorrow afternoon', at: at(1, 13), today: false },
    ...(monday > 1 ? [{ label: 'Next Monday', at: at(monday, 9), today: false }] : []),
  ].map((c) => ({ label: c.label, at: c.at, hint: say(c.at, c.today) }));
}

/** Local time in the form a datetime field wants. */
const field = (ms: number): string => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return d.toISOString().slice(0, 16);
};

export function WhenMenu({
  anchor,
  title,
  onPick,
  onClose,
  align,
}: {
  anchor: RefObject<HTMLElement | null>;
  title: string;
  onPick: (ms: number) => void;
  onClose: () => void;
  align?: 'start' | 'end';
}): ReactElement {
  const [value, setValue] = useState(() => field(at(1, 9)));
  const ms = new Date(value).getTime();
  const ok = Number.isFinite(ms) && ms > Date.now();
  const pick = (when: number): void => {
    onClose();
    onPick(when);
  };
  return (
    <Popover anchor={anchor} onClose={onClose} align={align} aria-label={title}>
      <p className="px-3 pb-1.5 pt-2 text-[17px] font-[650] tracking-[-0.02em]">{title}</p>
      <MenuList
        label={title}
        onDone={onClose}
        items={choices().map((c) => ({
          label: c.label,
          hint: c.hint,
          icon: <Clock aria-hidden />,
          onSelect: () => pick(c.at),
        }))}
      />
      <form
        className="mt-1 flex items-center gap-2 border-t border-line p-2 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) pick(ms);
        }}
      >
        <Input
          type="datetime-local"
          aria-label="Pick a date and time"
          min={field(Date.now())}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <Button type="submit" variant="plain" size="sm" disabled={!ok}>
          Set
        </Button>
      </form>
    </Popover>
  );
}
