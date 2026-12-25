/** The moving pictures on the home page: small pieces of the product drawn in
 *  HTML. Each one is a scene that plays from the top when it scrolls into view,
 *  replays while it stays there, and sits still (in its finished state) when it
 *  is off screen, before JavaScript runs, or with reduced motion. Only opacity
 *  and transform move. Everything here is decoration, so it is aria-hidden;
 *  the text beside it says the same thing. */
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from 'react';
import {
  Archive,
  Bold,
  CalendarClock,
  Check,
  Clock,
  FilePenLine,
  Funnel,
  Inbox,
  Italic,
  Link2,
  List,
  Mails,
  Paperclip,
  Search,
  Send,
  ShieldAlert,
  Trash2,
} from 'lucide-react';

/** Seconds into the scene at which an element starts moving. */
export const at = (d: number, len?: number): CSSProperties =>
  ({ '--d': `${d}s`, ...(len ? { '--len': `${len}s` } : {}) }) as CSSProperties;

/** Plays `children` every `seconds` while at least a third of it is visible. */
export function Scene({
  seconds,
  className = '',
  onEnd,
  children,
}: {
  seconds: number;
  className?: string;
  /** Called when a play-through finishes, instead of replaying. */
  onEnd?: () => void;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState(0);
  const end = useRef(onEnd);
  end.current = onEnd;
  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer: number | undefined;
    const seen = new IntersectionObserver(
      ([entry]) => {
        window.clearInterval(timer);
        if (!entry.isIntersecting) return setRun(0);
        setRun((r) => r + 1);
        timer = window.setInterval(() => {
          if (document.hidden) return;
          if (end.current) end.current();
          else setRun((r) => r + 1);
        }, seconds * 1000);
      },
      { threshold: 0.3 }
    );
    seen.observe(el);
    return () => {
      seen.disconnect();
      window.clearInterval(timer);
    };
  }, [seconds]);
  return (
    <div ref={ref} aria-hidden="true" className={`min-w-0 ${run ? 'play' : ''} ${className}`}>
      <div key={run} className="h-full">
        {children}
      </div>
    </div>
  );
}

/** Text that appears word by word, as if typed. */
function Typed({ text, d, gap = 0.09 }: { text: string; d: number; gap?: number }): ReactElement {
  return (
    <>
      {text.split(' ').map((w, i) => (
        <span key={i} className="a-word" style={at(d + i * gap)}>
          {w}{' '}
        </span>
      ))}
    </>
  );
}

const TINTS = ['#ffd0c7', '#ffd9b3', '#cfe3bd', '#c3def0', '#ddd3f7', '#b9e4d3', '#f6e3a1'];

export function Face({
  name,
  tint,
  size = 38,
}: {
  name: string;
  tint: number;
  size?: number;
}): ReactElement {
  const initials = name
    .split(/[\s@.]+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full font-semibold text-[#141416]"
      style={{ width: size, height: size, background: TINTS[tint], fontSize: size * 0.36 }}
    >
      {initials}
    </span>
  );
}

function Row({
  name,
  tint,
  subject,
  text,
  time,
  unread,
  className = '',
  style,
  extra,
}: {
  name: string;
  tint: number;
  subject: string;
  text: string;
  time: string;
  unread?: boolean;
  className?: string;
  style?: CSSProperties;
  extra?: ReactNode;
}): ReactElement {
  return (
    <div className={`flex items-center gap-3 px-3 py-2.5 ${className}`} style={style}>
      <Face name={name} tint={tint} />
      <span className="min-w-0 flex-1 leading-snug">
        <span className="flex items-baseline gap-2">
          <span className={`truncate ${unread ? 'font-semibold' : 'font-medium'}`}>{name}</span>
          <span className="ml-auto shrink-0 text-[13px] text-mute">{time}</span>
        </span>
        <span className="block truncate text-[14px]">
          <span className={unread ? 'font-semibold' : ''}>{subject}</span>
          <span className="text-mute"> {text}</span>
        </span>
      </span>
      {extra}
      {unread && <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-p" />}
    </div>
  );
}

/* ---------------------------------- hero --------------------------------- */

const FOLDERS = [
  [Inbox, 'Inbox', '3'],
  [Clock, 'Snoozed', ''],
  [Send, 'Sent', ''],
  [FilePenLine, 'Drafts', '1'],
  [CalendarClock, 'Scheduled', '2'],
  [Mails, 'All mail', ''],
  [ShieldAlert, 'Spam', ''],
  [Trash2, 'Trash', ''],
] as const;

/** An envelope opens, the mailbox slides out of it and fills with mail. Runs
 *  once, on CSS alone, right after the first paint. */
export function HeroStage(): ReactElement {
  return (
    <div className="stage" aria-hidden="true">
      <div className="env-flap" />
      <div className="env-back" />
      <div className="env-win">
        <aside className="hidden w-[196px] shrink-0 flex-col gap-0.5 bg-side p-3 text-[14.5px] md:flex">
          <span className="mb-2 flex h-11 items-center justify-center rounded-full bg-p font-semibold">
            New email
          </span>
          {FOLDERS.map(([Icon, label, n], i) => (
            <span
              key={label}
              className={`flex h-9 items-center gap-2.5 rounded-full px-3 ${i === 0 ? 'bg-[#ffd9d3] font-semibold' : ''}`}
            >
              <Icon className="h-4 w-4" />
              {label}
              <span className="ml-auto text-[13px] text-mute">{n}</span>
            </span>
          ))}
        </aside>
        <div className="min-w-0 flex-1 p-2 text-[15px] sm:p-3 lg:max-w-[380px]">
          <p className="px-3 pb-2 pt-1 text-[21px] font-semibold tracking-tight">Inbox</p>
          <div>
            <Row
              name="Jane Cooper"
              tint={0}
              subject="Re: Your receipt #4821"
              text="Can you switch our billing address"
              time="9:41"
              unread
              className="a-in rounded-2xl bg-well"
              style={at(2.5)}
            />
            <Row
              name="Leo Park"
              tint={3}
              subject="Re: Reset your password"
              text="Worked, thanks!"
              time="8:02"
              unread
              className="a-in"
              style={at(2.2)}
            />
            <Row
              name="Mia Chen"
              tint={2}
              subject="Question about the API"
              text="Is there a way to"
              time="Tue"
              unread
              className="a-in"
              style={at(1.9)}
            />
            <Row
              name="Sam Rivera"
              tint={4}
              subject="Launch notes"
              text="Two small changes before Friday"
              time="Tue"
              className="a-in"
              style={at(1.7)}
            />
            <Row
              name="Ada Osei"
              tint={6}
              subject="Berlin office"
              text="The new address is attached"
              time="Mon"
              className="a-in"
              style={at(1.5)}
            />
          </div>
        </div>
        <div className="hidden min-w-0 flex-[1.3] flex-col gap-4 border-l border-line p-6 text-[15px] lg:flex">
          <p className="text-[23px] font-semibold tracking-tight">Re: Your receipt #4821</p>
          <div
            className="a-in flex items-center gap-3 rounded-2xl border border-line px-4 py-3 text-mute"
            style={at(2.7)}
          >
            <Send className="h-4 w-4" /> You sent this receipt
            <span className="tag ok ml-auto">Delivered</span>
          </div>
          <div className="a-in" style={at(2.9)}>
            <span className="flex items-center gap-3">
              <Face name="Jane Cooper" tint={0} size={34} />
              <b>Jane Cooper</b>
              <span className="ml-auto text-[13px] text-mute">9:41</span>
            </span>
            <p className="mt-2.5">
              Payment went out this morning. Can you switch our billing address to the Berlin
              office?
            </p>
          </div>
          <div className="a-in rounded-2xl border border-edge p-4" style={at(3.2)}>
            <Typed text="Done. Your next receipt will show the Berlin address." d={3.5} />
          </div>
        </div>
      </div>
      <svg className="env-pocket" viewBox="0 0 1000 240" preserveAspectRatio="none">
        <path
          d="M0 0 452 146q48 26 96 0L1000 0v240H0Z"
          fill="color-mix(in oklab,var(--p) 84%,#141416)"
        />
      </svg>
      <div className="env-seal" />
    </div>
  );
}

/* --------------------------------- mailbox -------------------------------- */

function Frame({ title, children }: { title: ReactNode; children: ReactNode }): ReactElement {
  return (
    <div className="relative mx-auto flex h-full max-w-[560px] flex-col overflow-hidden rounded-[26px] border border-line bg-card text-[15px]">
      <div className="flex h-[58px] shrink-0 items-center gap-2.5 border-b border-line px-5 text-[17px] font-semibold tracking-tight">
        {title}
      </div>
      <div className="relative min-h-0 flex-1 p-3">{children}</div>
    </div>
  );
}

function Toast({
  children,
  className = '',
  style,
}: {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
}): ReactElement {
  return (
    <div
      className={`absolute inset-x-0 bottom-5 mx-auto flex h-12 w-max items-center gap-4 overflow-hidden rounded-full bg-[#141416] px-6 text-white ${className}`}
      style={style}
    >
      {children}
    </div>
  );
}

function ComposeDemo(): ReactElement {
  return (
    <Frame title="Reply to Jane Cooper">
      <div className="flex items-center gap-2 px-2 pb-3 text-mute">
        To <span className="tag">jane@customer.io</span>
        <span className="ml-auto text-[14px]">Cc Bcc</span>
      </div>
      <p className="min-h-[132px] border-t border-line px-2 pt-4 text-[16px] leading-relaxed">
        <Typed
          text="Hi Jane, done. Your next receipt will show the Berlin address. Thanks for telling us."
          d={0.5}
        />
        <span className="a-in mt-3 block text-mute" style={at(2.1)}>
          Sam Rivera
          <br />
          Acme support
        </span>
      </p>
      <div className="mt-3 flex items-center gap-4 px-2 [&>svg]:h-[18px] [&>svg]:w-[18px]">
        <span className="a-press btn p" style={at(2.8)}>
          <Send /> Send
        </span>
        <Bold /> <Italic /> <List /> <Link2 /> <Paperclip />
      </div>
      <Toast className="a-show" style={at(3.2, 2.6)}>
        Sending <b className="underline underline-offset-4">Undo</b>
        <i
          className="a-drain absolute inset-x-0 bottom-0 h-[3px] origin-left bg-p"
          style={at(3.3)}
        />
      </Toast>
      <Toast className="a-in" style={at(6)}>
        <Check className="h-4 w-4 text-p" /> Sent
      </Toast>
    </Frame>
  );
}

function ScheduleDemo(): ReactElement {
  const times = [
    ['Tomorrow morning', '8:00'],
    ['Tomorrow afternoon', '13:00'],
    ['Monday morning', '8:00'],
  ];
  return (
    <Frame
      title={
        <>
          <CalendarClock className="h-5 w-5" /> Schedule send
        </>
      }
    >
      <div className="relative">
        <i
          className="a-pick absolute inset-x-0 top-0 h-[54px] rounded-2xl bg-well"
          style={{ transform: 'translateY(200%)' }}
        />
        {times.map(([t, h]) => (
          <div key={t} className="relative flex h-[54px] items-center px-4">
            {t} <span className="ml-auto text-mute">{h}</span>
          </div>
        ))}
      </div>
      <p className="mt-3 border-t border-line px-3 pb-1 pt-4 text-[14px] text-mute">Scheduled</p>
      <Row
        name="Mia Chen"
        tint={2}
        subject="Your question about the API"
        text="Hi Mia"
        time="Mon 8:00"
        className="a-in"
        style={at(3.2)}
      />
      <Row
        name="Leo Park"
        tint={3}
        subject="Contract renewal"
        text="Attached is the"
        time="1 Mar"
      />
    </Frame>
  );
}

function SnoozeDemo(): ReactElement {
  return (
    <Frame
      title={
        <>
          <Inbox className="h-5 w-5" /> Inbox
        </>
      }
    >
      <div className="relative h-[72px]">
        <Row
          name="Ada Osei"
          tint={6}
          subject="Berlin office"
          text="The new address is"
          time="Now"
          unread
          className="a-snooze absolute inset-0 rounded-2xl bg-well"
        />
        <span
          className="a-show absolute inset-0 flex items-center gap-3 px-5 text-mute"
          style={at(1.9, 2.2)}
        >
          <Clock className="h-5 w-5" /> Snoozed until tomorrow, 8:00
        </span>
      </div>
      <Row
        name="Jane Cooper"
        tint={0}
        subject="Re: Your receipt #4821"
        text="Thanks!"
        time="9:41"
      />
      <Row
        name="Leo Park"
        tint={3}
        subject="Re: Reset your password"
        text="Worked, thanks!"
        time="8:02"
      />
      <Row name="Sam Rivera" tint={4} subject="Launch notes" text="Two small changes" time="Tue" />
      <Toast className="a-in" style={at(4.6)}>
        <Clock className="h-4 w-4 text-p" /> Tomorrow, 8:00. It’s back in your inbox
      </Toast>
    </Frame>
  );
}

function FilterDemo(): ReactElement {
  const mail: [string, number, string, number][] = [
    ['Cloud invoice', 0, 'billing@', 0],
    ['Weekly digest', 1, 'news@', 1],
    ['Payout sent', 0, 'billing@', 0],
    ['Can you help?', 2, 'jane@', 2],
  ];
  const lanes = [
    [Archive, 'Archive'],
    [Trash2, 'Trash'],
    [Inbox, 'Inbox'],
  ] as const;
  return (
    <Frame
      title={
        <>
          <Funnel className="h-5 w-5" /> Filters
        </>
      }
    >
      <div className="grid gap-2 px-1 text-[14.5px]">
        <p className="rounded-2xl bg-well px-4 py-2.5">
          From has <b>billing@</b> <span className="text-mute">then</span> <b>archive it</b>
        </p>
        <p className="rounded-2xl bg-well px-4 py-2.5">
          From has <b>news@</b> <span className="text-mute">then</span> <b>move it to Trash</b>
        </p>
      </div>
      <div className="absolute inset-x-4 bottom-4 grid h-[182px] grid-cols-3 gap-2">
        {lanes.map(([Icon, label], lane) => (
          <div key={label} className="flex flex-col justify-end rounded-2xl border border-line p-2">
            {mail.map(([subject, to, from, tint], i) =>
              to === lane ? (
                <span
                  key={subject}
                  className="a-fall mb-1.5 truncate rounded-xl px-2.5 py-1.5 text-[13px] font-medium leading-tight text-[#141416]"
                  style={{ ...at(0.6 + i * 0.9), background: TINTS[tint] }}
                >
                  {subject}
                  <span className="block truncate font-normal opacity-75">{from}</span>
                </span>
              ) : null
            )}
            <span className="flex items-center gap-2 px-1 pt-1 text-[14px] font-semibold">
              <Icon className="h-4 w-4" /> {label}
            </span>
          </div>
        ))}
      </div>
    </Frame>
  );
}

function SearchDemo(): ReactElement {
  return (
    <Frame
      title={
        <>
          <Search className="h-5 w-5" />
          <span className="font-medium">
            <Typed text="from:ada has:attachment berlin" d={0.5} gap={0.5} />
          </span>
        </>
      }
    >
      <p className="px-3 pb-1 pt-1 text-[14px] text-mute">Best matches</p>
      <Row
        name="Ada Osei"
        tint={6}
        subject="Berlin office"
        text="The new address is attached"
        time="Mon"
        className="a-in"
        style={at(1.9)}
        extra={<Paperclip className="h-4 w-4" />}
      />
      <Row
        name="Ada Osei"
        tint={6}
        subject="Berlin floor plan"
        text="Third floor, on the left"
        time="12 Feb"
        className="a-in"
        style={at(2.05)}
        extra={<Paperclip className="h-4 w-4" />}
      />
      <Row
        name="Ada Osei"
        tint={6}
        subject="Lease for Berlin"
        text="Signed copy for your files"
        time="3 Feb"
        className="a-in"
        style={at(2.2)}
        extra={<Paperclip className="h-4 w-4" />}
      />
      <div className="a-in absolute inset-x-4 bottom-5 flex flex-wrap gap-2" style={at(2.7)}>
        {['from:', 'to:', 'has:attachment', 'is:unread'].map((f) => (
          <span key={f} className="tag font-mono !text-[12.5px]">
            {f}
          </span>
        ))}
      </div>
    </Frame>
  );
}

function AwayDemo(): ReactElement {
  return (
    <Frame title="Auto-reply">
      <div className="flex items-center gap-4 px-2 py-1">
        <span className="flex-1">
          <b>On from 20 Feb to 27 Feb</b>
          <span className="block text-[14px] text-mute">
            It stops by itself after the last day.
          </span>
        </span>
        <span className="relative h-7 w-12 rounded-full bg-[#141416]">
          <i
            className="a-knob absolute left-6 top-1 h-5 w-5 rounded-full bg-white"
            style={at(0.5)}
          />
        </span>
      </div>
      <div className="mt-4 grid gap-3 border-t border-line pt-5">
        <div className="a-in mr-14 rounded-[20px] rounded-bl-md bg-well px-4 py-3" style={at(1.4)}>
          <b className="block text-[13.5px]">Leo Park</b>
          Do you have a minute this week?
        </div>
        <div
          className="a-in ml-14 rounded-[20px] rounded-br-md bg-p px-4 py-3 text-[#141416]"
          style={at(2.6)}
        >
          Thanks for your email. I’m away until 27 February and will answer when I’m back.
        </div>
        <p className="a-in justify-self-end text-[14px] text-mute" style={at(3.2)}>
          Sent once per person
        </p>
      </div>
    </Frame>
  );
}

export const MAIL_DEMOS: {
  title: string;
  body: string;
  seconds: number;
  Demo: () => ReactElement;
}[] = [
  {
    title: 'Write, send and undo',
    body: 'Bold, lists, links and attachments, with your signature. Undo stops an email just after you press Send.',
    seconds: 8.5,
    Demo: ComposeDemo,
  },
  {
    title: 'Schedule send',
    body: 'Pick a time and the email goes out then. Until it does, it waits in Scheduled.',
    seconds: 7,
    Demo: ScheduleDemo,
  },
  {
    title: 'Snooze',
    body: 'Hide a conversation until you need it. It comes back to the top of your inbox.',
    seconds: 8,
    Demo: SnoozeDemo,
  },
  {
    title: 'Filters',
    body: 'Sort email as it arrives, by who sent it or what it says.',
    seconds: 7,
    Demo: FilterDemo,
  },
  {
    title: 'Search',
    body: 'Search senders, subjects and text, and narrow it down with from: or has:attachment.',
    seconds: 7,
    Demo: SearchDemo,
  },
  {
    title: 'Auto-reply',
    body: 'Set the dates and a message. Each person who writes gets it once.',
    seconds: 7.5,
    Demo: AwayDemo,
  },
];

/* ---------------------------------- team ---------------------------------- */

export function TeamDemo(): ReactElement {
  const people: [string, number, string, boolean][] = [
    ['Sam Rivera', 4, 'sam@acme.dev', true],
    ['Kai Lund', 5, 'kai@acme.dev', true],
    ['Ada Osei', 6, 'ada@acme.dev', false],
  ];
  return (
    <Scene seconds={9} className="min-h-[430px]">
      <div className="grid gap-3">
        {people.map(([name, tint, own, shared], i) => (
          <div
            key={name}
            className="a-in flex flex-wrap items-center gap-x-4 gap-y-2 rounded-[24px] border border-line bg-card p-4"
            style={at(0.1 + i * 0.25)}
          >
            <Face name={name} tint={tint} size={46} />
            <span className="mr-auto min-w-[130px] leading-snug">
              <b>{name}</b>
              <span className="block text-[14.5px] text-mute">{own}</span>
            </span>
            <span className="flex gap-2">
              <span className="tag">Private</span>
              {shared && (
                <span className="a-pop tag p" style={at(1.3 + i * 0.3)}>
                  support@
                </span>
              )}
            </span>
          </div>
        ))}
        <div className="col a-in mt-2 rounded-[24px] p-5" style={at(2.4)}>
          <p className="flex items-center gap-3 text-[18px] font-semibold tracking-tight">
            support@acme.dev
            <span className="ml-auto text-[14px] font-medium text-mute">Shared by 2 people</span>
          </p>
          <div className="mt-4 grid gap-2.5 text-[15px]">
            <p className="a-in flex items-center gap-2.5" style={at(3.2)}>
              <Face name="Kai Lund" tint={5} size={28} /> <b>Kai</b> replied to Jane Cooper
              <span className="ml-auto text-[14px] text-mute">9:44</span>
            </p>
            <p className="a-in flex items-center gap-2.5" style={at(4.1)}>
              <Face name="Sam Rivera" tint={4} size={28} /> <b>Sam</b> replied to Mia Chen
              <span className="ml-auto text-[14px] text-mute">10:02</span>
            </p>
          </div>
        </div>
      </div>
    </Scene>
  );
}

/* --------------------------------- sending -------------------------------- */

/** One email through the API, with its status as Cloudflare reports it. */
export function DeliveryDemo(): ReactElement {
  const steps: [string, string, number][] = [
    ['Accepted by Cloudflare', '200, with the email’s id', 0.6],
    ['Delivered', 'To jane@customer.io', 1.9],
    ['Webhook sent to your app', 'email.delivered', 2.9],
    ['Jane replied', 'In support@, under this email', 4.2],
  ];
  return (
    <Scene seconds={8}>
      <ol className="relative grid gap-7">
        <i className="absolute bottom-6 left-[17px] top-6 w-0.5 bg-[var(--line)]" />
        <i
          className="a-line absolute bottom-6 left-[17px] top-6 w-0.5 origin-top bg-p"
          style={at(0.6)}
        />
        {steps.map(([t, s, d]) => (
          <li key={t} className="relative flex items-center gap-4">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--line)]">
              <span
                className="a-pop flex h-9 w-9 items-center justify-center rounded-full bg-p text-[#141416]"
                style={at(d)}
              >
                <Check className="h-[18px] w-[18px]" strokeWidth={2.6} />
              </span>
            </span>
            <span className="leading-snug">
              <b className="text-[17px]">{t}</b>
              <span className="block text-[15px] text-mute">{s}</span>
            </span>
          </li>
        ))}
      </ol>
    </Scene>
  );
}

/* --------------------------------- agents --------------------------------- */

export function AgentDemo(): ReactElement {
  const calls: [string, string, number][] = [
    ['list_replies', '2 unread: Jane Cooper, Mia Chen', 1.6],
    ['get_conversation', 'Receipt #4821, “switch to Berlin?”', 2.7],
    ['reply_to', 'Sent from support@acme.dev', 5.2],
  ];
  return (
    <Scene seconds={10.5}>
      <div className="dk min-h-[440px] rounded-[28px] p-5 text-[15px] sm:p-7">
        <p className="ml-auto w-max max-w-[88%] rounded-[22px] rounded-br-md bg-[#3a3a40] px-4 py-2.5">
          <Typed text="Any customer replies I haven’t answered?" d={0.3} />
        </p>
        <div className="mt-6 grid gap-3">
          {calls.slice(0, 2).map((c) => (
            <Call key={c[0]} call={c} />
          ))}
          <p className="a-in max-w-[92%] py-1.5 text-[16px] leading-relaxed" style={at(3.8)}>
            One. Jane wants her billing address changed to Berlin. I’ll tell her it’s done.
          </p>
          <Call call={calls[2]} />
          <div
            className="a-in rounded-[20px] bg-p px-5 py-4 leading-relaxed text-[#141416]"
            style={at(5.9)}
          >
            <b className="block text-[14px]">Reply to Jane Cooper</b>
            <Typed
              text="Done! Your next receipt will show the Berlin address. Thanks, Jane."
              d={6.1}
            />
          </div>
        </div>
      </div>
    </Scene>
  );
}

function Call({ call: [tool, result, d] }: { call: [string, string, number] }): ReactElement {
  return (
    <div
      className="a-in flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-line px-4 py-2.5"
      style={at(d)}
    >
      <Check className="h-4 w-4 text-ok" />
      <code className="font-mono text-[13.5px]">{tool}</code>
      <span className="text-[14px] text-mute">{result}</span>
    </div>
  );
}

/* ---------------------------------- setup --------------------------------- */

const PLAN = [
  'Create the database',
  'Add your sending domain',
  'Create the storage bucket',
  'Deploy the send Worker',
  'Deploy the dashboard Worker',
  'Deploy the inbound Worker',
  'Check everything works',
];

export function SetupDemo(): ReactElement {
  return (
    <Scene seconds={9}>
      <div className="rounded-[28px] border border-line bg-card p-6 sm:p-8">
        <p className="flex items-center gap-3 text-[20px] font-semibold tracking-tight">
          Setting up Postey
          <span className="a-in tag ok ml-auto" style={at(5.6)}>
            Running
          </span>
        </p>
        <div className="mt-5 h-2 overflow-hidden rounded-full bg-well">
          <i className="a-fill block h-full origin-left rounded-full bg-p" style={at(0.5)} />
        </div>
        <ol className="mt-6 grid gap-3.5 text-[16px]">
          {PLAN.map((s, i) => (
            <li key={s} className="flex items-center gap-3.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-full border border-edge">
                <span
                  className="a-pop flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-p text-[#141416]"
                  style={at(0.9 + i * 0.66)}
                >
                  <Check className="h-3.5 w-3.5" strokeWidth={3} />
                </span>
              </span>
              {s}
            </li>
          ))}
        </ol>
      </div>
    </Scene>
  );
}
