import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { createFileRoute, Link } from '@tanstack/react-router';
import {
  AtSign,
  Ban,
  DatabaseBackup,
  Eye,
  FileText,
  Forward,
  Globe,
  ImageOff,
  Inbox,
  Keyboard,
  KeyRound,
  ListChecks,
  Mails,
  Paperclip,
  PenLine,
  Play,
  Plus,
  RefreshCw,
  ReplyAll,
  Type,
  UsersRound,
  Webhook,
  X,
  type LucideIcon,
} from 'lucide-react';
import { GITHUB_URL, SiteChrome } from '../site/chrome';
import {
  AgentDemo,
  DeliveryDemo,
  HeroStage,
  MAIL_DEMOS,
  Scene,
  SetupDemo,
  TeamDemo,
} from '../site/demos';
import { track } from '../site/track';
import '../site/home.css';

export const Route = createFileRoute('/')({
  component: Landing,
  // Stay in the entry script: a first visit should not wait for a second one.
  codeSplitGroupings: [],
});

/* The page follows the product: the mailbox, the team, the sending API, agents,
 * setup, what it costs, questions. Headings name the feature. Every section has
 * a picture that explains it without the text. Copy stays plain. */

const SELF_HOST_URL = `${GITHUB_URL}/blob/main/docs/self-hosting.md`;

const MAILBOX_LIST: [LucideIcon, string, string][] = [
  [Inbox, 'Folders', 'Inbox, Sent, Drafts, Scheduled, Snoozed, Spam, Trash and All mail.'],
  [ReplyAll, 'Reply all, Cc and Bcc', 'Conversations stay together, replies included.'],
  [Forward, 'Forward', 'Pass an email on, attachments included.'],
  [Type, 'Rich text', 'Bold, lists, links and quotes.'],
  [Paperclip, 'Attachments', 'Kept in your own R2 bucket. Send up to 4 MB per email.'],
  [PenLine, 'Signatures', 'Added under the emails you write.'],
  [UsersRound, 'Contacts', 'People you email fill in as you type.'],
  [Ban, 'Block a sender', 'Their email stops reaching your inbox.'],
  [ImageOff, 'Tracking images blocked', 'Remote images stay hidden until you ask for them.'],
  [AtSign, 'support+tag@', 'Mail to a tagged address lands in support@.'],
  [Eye, 'Live updates', 'New mail appears in every open tab.'],
];

const KEYS: [string, string][] = [
  ['C', 'New email'],
  ['R', 'Reply'],
  ['A', 'Reply all'],
  ['F', 'Forward'],
  ['E', 'Archive'],
  ['/', 'Search'],
];

const SENDING_LIST: [LucideIcon, string, string][] = [
  [Mails, 'Email log', 'Every email you send, with the delivery status of each recipient.'],
  [FileText, 'Templates', 'Saved versions, variables and test sends.'],
  [Ban, 'Suppressions', 'Addresses that bounced or complained are never mailed again.'],
  [Webhook, 'Webhooks', 'Signed, retried, and listed in a delivery log.'],
  [KeyRound, 'API keys', 'Stored as hashes. Limit a key to one domain if you like.'],
];

const RUN_LIST: [LucideIcon, string, string][] = [
  [Globe, 'Domains', 'Steps for sending and receiving, each checked as you go.'],
  [DatabaseBackup, 'Nightly backups', 'Every table, to your own R2. The last 14 days are kept.'],
  [RefreshCw, 'One-click updates', 'With release notes, in the dashboard.'],
  [ListChecks, 'Open source', 'MIT licensed. Read it, change it, host it.'],
];

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: 'Can Postey replace my mailbox?',
    a: 'Yes, for addresses on your own domain. You get Sent, Drafts, Scheduled, Snoozed, Spam and Trash, plus search, filters, contacts, signatures and auto-reply. You use it in the browser.',
  },
  {
    q: 'What do I need?',
    a: 'A Cloudflare account on the Workers Paid plan, with your domain on Cloudflare DNS.',
  },
  {
    q: 'How does email reach Postey?',
    a: 'You turn on Email Routing for your domain in Cloudflare and send its mail to Postey. Postey shows you each step and checks that it worked.',
  },
  {
    q: 'Does my mail leave my account?',
    a: 'No. postey.app only hosts the install wizard and the release notes.',
  },
  {
    q: 'Can my team use it?',
    a: 'Yes. Admins run everything. Members get their own mailbox and any shared mailboxes you give them.',
  },
  {
    q: 'How many emails can I send a day?',
    a: 'Cloudflare sets a daily limit that grows as you send clean mail. If you reach it, the API answers 429 and tells you when to retry.',
  },
  {
    q: "What doesn't Postey do?",
    a: 'On purpose: no marketing campaigns. Not yet: sending many emails in one API call.',
  },
  {
    q: 'Can I install it without postey.app?',
    a: (
      <>
        Yes. The{' '}
        <a
          href={SELF_HOST_URL}
          onClick={() => track('self_host_click', { where: 'faq' })}
          className="lnk"
        >
          self-hosting guide
        </a>{' '}
        deploys the same Workers with wrangler.
      </>
    ),
  },
];

/* ------------------------------- building blocks ------------------------------ */

function H2({ children }: { children: ReactNode }): ReactElement {
  return <h2 className="text-[clamp(38px,5.2vw,72px)]">{children}</h2>;
}

function Lead({ children }: { children: ReactNode }): ReactElement {
  return (
    <p className="mt-5 max-w-[36em] text-[18px] leading-relaxed text-mute sm:text-[19px]">
      {children}
    </p>
  );
}

function Features({
  items,
  className = '',
}: {
  items: [LucideIcon, string, string][];
  className?: string;
}): ReactElement {
  return (
    <ul className={`grid gap-x-10 ${className}`}>
      {items.map(([Icon, title, body]) => (
        <li key={title} className="flex gap-4 border-t border-line py-5">
          <Icon className="mt-0.5 h-[22px] w-[22px] shrink-0" strokeWidth={1.8} />
          <span className="leading-snug">
            <b className="text-[17px]">{title}</b>
            <span className="mt-1 block text-[15.5px] text-mute">{body}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/* --------------------------------- sections -------------------------------- */

function Hero({ onFilm }: { onFilm: () => void }): ReactElement {
  return (
    <section id="top" className="px-3">
      <div className="col overflow-hidden rounded-[36px] px-5 pt-14 sm:px-10 sm:pt-20">
        <div className="mx-auto max-w-[1240px]">
          <h1 className="max-w-[10.5em] text-[clamp(44px,7.6vw,112px)] leading-[0.98] tracking-[-0.055em]">
            Email for your team, your apps and your agents
          </h1>
          <div className="mt-8 flex flex-wrap items-end justify-between gap-x-12 gap-y-7">
            <p className="max-w-[31em] text-[18px] leading-relaxed sm:text-[20px]">
              Postey is a complete mailbox, shared team mailboxes and a sending API. It’s open
              source and runs in your own Cloudflare account.
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <Link
                to="/deploy"
                onClick={() => track('cta_deploy_click', { where: 'hero' })}
                className="btn d big"
              >
                Set up Postey
              </Link>
              <button type="button" onClick={onFilm} className="btn big">
                <Play className="fill-current" />
                Watch the film <span className="font-normal text-mute">1:08</span>
              </button>
              <a
                href="#journey"
                onClick={() => track('how_it_works_click')}
                className="lnk py-2 text-[17px] sm:px-3 font-semibold"
              >
                How setup works
              </a>
            </div>
          </div>
        </div>
        <HeroStage />
      </div>
    </section>
  );
}

function MailboxSection(): ReactElement {
  const [active, setActive] = useState(0);
  // Plays through the six until the visitor picks one (or points at them).
  const [auto, setAuto] = useState(true);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const { Demo, seconds, title, body } = MAIL_DEMOS[active];
  const choose = (i: number): void => {
    setAuto(false);
    setActive(i);
  };
  return (
    <section id="inbox" className="shell pt-28 sm:pt-36">
      <div className="rise">
        <H2>A complete mailbox</H2>
        <Lead>
          Read, write and organise email for every address on your domain. When someone answers an
          email your app sent, the reply shows up right under it.
        </Lead>
      </div>
      <div className="mt-12 grid grid-cols-[minmax(0,1fr)] items-stretch gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        <div
          role="tablist"
          aria-label="Mailbox features"
          aria-orientation="vertical"
          className="flex flex-wrap gap-2 lg:grid lg:content-start lg:gap-1"
          onPointerEnter={() => setAuto(false)}
          onFocus={() => setAuto(false)}
          onKeyDown={(e) => {
            const move = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
            if (!move) return;
            e.preventDefault();
            const next = (active + move + MAIL_DEMOS.length) % MAIL_DEMOS.length;
            choose(next);
            tabs.current[next]?.focus();
          }}
        >
          {MAIL_DEMOS.map((d, i) => (
            <button
              key={d.title}
              ref={(el) => {
                tabs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`mail-tab-${i}`}
              aria-selected={i === active}
              aria-controls="mail-demo"
              tabIndex={i === active ? 0 : -1}
              onClick={() => choose(i)}
              className="pick"
            >
              <b className="tracking-tight lg:text-[19px]">{d.title}</b>
              <span className="mt-0.5 hidden lg:block text-[15.5px] leading-snug text-mute">
                {d.body}
              </span>
            </button>
          ))}
        </div>
        {/* On a phone the tabs are names only; the text of the chosen one sits here. */}
        <p className="min-h-[4.5em] text-[17px] text-mute sm:min-h-[3em] lg:hidden">{body}</p>
        <div
          id="mail-demo"
          role="tabpanel"
          aria-labelledby={`mail-tab-${active}`}
          className="flex items-center rounded-[32px] bg-side p-3 sm:p-10"
        >
          <Scene
            key={title}
            seconds={seconds}
            onEnd={auto ? () => setActive((a) => (a + 1) % MAIL_DEMOS.length) : undefined}
            className="h-[430px] w-full"
          >
            <Demo />
          </Scene>
        </div>
      </div>
      <Features
        items={MAILBOX_LIST}
        className="rise mt-16 sm:grid-cols-2 lg:grid-cols-3 sm:[&>li:first-child]:col-span-2"
      />
      <div className="rise flex flex-wrap items-center gap-x-8 gap-y-4 border-y border-line py-6">
        <span className="flex items-center gap-4">
          <Keyboard className="h-[22px] w-[22px]" strokeWidth={1.8} />
          <b className="text-[17px]">Keyboard shortcuts</b>
        </span>
        {KEYS.map(([k, what]) => (
          <span key={k} className="flex items-center gap-2.5 text-[15.5px] text-mute">
            <kbd className="flex h-8 min-w-8 items-center justify-center rounded-[10px] border border-edge font-sans text-[15px] font-semibold text-ink">
              {k}
            </kbd>
            {what}
          </span>
        ))}
      </div>
    </section>
  );
}

function TeamSection(): ReactElement {
  return (
    <section id="team" className="px-3 pt-28 sm:pt-36">
      <div className="rounded-[36px] bg-side px-4 py-16 sm:px-10 sm:py-24">
        <div className="mx-auto grid max-w-[1240px] items-center gap-14 lg:grid-cols-2">
          <div className="rise">
            <H2>Private and shared mailboxes for your team</H2>
            <Lead>
              Everyone gets a mailbox of their own, like sam@acme.dev, and signs in with it. Share
              support@ or billing@ with the people who answer them, and see who sent each reply.
            </Lead>
            <ul className="mt-8 grid max-w-[34em] text-[17px]">
              {[
                'A member’s own mailbox is private, even from admins.',
                'Members can connect their own AI app with an inbox key.',
                'Invite, pause or remove people. There’s no price per seat.',
              ].map((t) => (
                <li key={t} className="border-t border-edge py-4">
                  {t}
                </li>
              ))}
            </ul>
          </div>
          <TeamDemo />
        </div>
      </div>
    </section>
  );
}

function SendSection(): ReactElement {
  return (
    <section id="send" className="px-3 pt-3">
      <div className="dk rounded-[36px] px-4 py-16 sm:px-10 sm:py-24">
        <div className="mx-auto max-w-[1240px]">
          <div className="rise">
            <H2>A sending API that works with Resend’s SDKs</H2>
            <Lead>
              Already on Resend? Change the key and the address. Every request tells you right away
              whether Cloudflare took the email.
            </Lead>
          </div>
          <div className="mt-12 grid grid-cols-[minmax(0,1fr)] items-center gap-12 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)]">
            <div className="min-w-0 rounded-[28px] border border-line bg-card">
              <pre className="overflow-x-auto p-6 font-mono text-[14px] leading-[1.75] sm:p-8">
                <code>
                  {'const resend = new Resend('}
                  <span className="text-p">'pk_live_…'</span>
                  {', {\n  baseUrl: '}
                  <span className="text-p">'https://acme-send.acme.workers.dev'</span>
                  {`,
});

await resend.emails.send({
  from: 'Acme <support@acme.dev>',
  to: 'jane@customer.io',
  subject: 'Your receipt #4821',
  html: receipt,
});`}
                </code>
              </pre>
              <dl className="grid gap-3 border-t border-line p-6 text-[15.5px] sm:px-8">
                {[
                  ['200', 'ok', 'Accepted. You get the email’s id.'],
                  ['429', 'warn', 'Daily limit reached. Retry with the same key; it sends once.'],
                  ['422', 'bad', 'Bounced or complained before, so it’s blocked.'],
                ].map(([code, tone, text]) => (
                  <div key={code} className="flex items-baseline gap-4">
                    <dt className={`tag ${tone} font-mono`}>{code}</dt>
                    <dd className="text-mute">{text}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <DeliveryDemo />
          </div>
          <Features
            items={SENDING_LIST}
            className="rise mt-16 sm:grid-cols-2 lg:grid-cols-3 sm:[&>li:first-child]:col-span-2"
          />
        </div>
      </div>
    </section>
  );
}

function AgentsSection(): ReactElement {
  return (
    <section id="agents" className="px-3 pt-3">
      <div className="col rounded-[36px] px-4 py-16 sm:px-10 sm:py-24">
        <div className="mx-auto grid max-w-[1240px] items-center gap-14 lg:grid-cols-2">
          <div className="rise">
            <H2>AI agents can read and reply</H2>
            <Lead>
              Postey has an MCP server built in. Connect Claude, Cursor or any app that speaks MCP
              with an API key, and it can read replies, open attachments and send answers.
            </Lead>
            <p className="mt-6 max-w-[36em] text-[17px] leading-relaxed">
              It has 12 tools. The same limits and suppression checks apply to an agent as to your
              own code.
            </p>
            <Link to="/docs" hash="mcp" className="btn d mt-8">
              Connect an agent
            </Link>
          </div>
          <AgentDemo />
        </div>
      </div>
    </section>
  );
}

function SetupSection(): ReactElement {
  const steps: [string, string][] = [
    ['Connect Cloudflare', 'Sign in or paste a token. It’s used for setup and never stored.'],
    ['Choose a domain and a name', 'The wizard creates the Workers, database, bucket and queue.'],
    [
      'Create your admin account',
      'Then turn on sending and receiving for your domain, step by step.',
    ],
  ];
  return (
    <section id="journey" className="shell pt-28 sm:pt-36">
      <div className="grid grid-cols-[minmax(0,1fr)] items-center gap-14 lg:grid-cols-2">
        <div>
          <div className="rise">
            <H2>Set up in about five minutes</H2>
            <Lead>
              A wizard installs Postey in your Cloudflare account. If it stops part-way, it carries
              on from there.
            </Lead>
          </div>
          <ol className="mt-9">
            {steps.map(([t, d], i) => (
              <li key={t} className="flex gap-5 border-t border-line py-5">
                <span className="w-5 shrink-0 text-[26px] font-semibold leading-none tracking-tight">
                  {i + 1}
                </span>
                <span className="leading-snug">
                  <b className="text-[18px]">{t}</b>
                  <span className="mt-1 block text-[16px] text-mute">{d}</span>
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="rounded-[32px] bg-side p-3 sm:p-10">
          <SetupDemo />
        </div>
      </div>
      <Features items={RUN_LIST} className="rise mt-16 sm:grid-cols-2 lg:grid-cols-4" />
      <span id="layer" />
    </section>
  );
}

function PricingSection(): ReactElement {
  return (
    <section id="pricing" className="px-3 pt-28 sm:pt-36">
      <div className="col rounded-[36px] px-4 py-16 sm:px-10 sm:py-24">
        <div className="mx-auto grid max-w-[1240px] items-center gap-14 lg:grid-cols-2">
          <div id="own" className="rise">
            <H2>Free and open source. You pay Cloudflare.</H2>
            <Lead>
              Postey is MIT licensed. Everything runs in your own Cloudflare account, and your mail
              never passes through us. Install it with the wizard, or{' '}
              <a
                href={SELF_HOST_URL}
                onClick={() => track('self_host_click', { where: 'own_it' })}
                className="lnk"
              >
                by hand with wrangler
              </a>
              .
            </Lead>
            <div className="mt-8 flex flex-wrap gap-2.5">
              <Link
                to="/deploy"
                onClick={() => track('cta_deploy_click', { where: 'own_it' })}
                className="btn d big"
              >
                Set up Postey
              </Link>
              <a
                href={GITHUB_URL}
                onClick={() => track('github_click', { where: 'own_it' })}
                className="btn big"
              >
                Read the code
              </a>
            </div>
          </div>
          <div className="rounded-[28px] bg-white p-7 [--line:#e8e8eb] [--mute:#66666d] sm:p-10">
            <p className="flex flex-wrap items-baseline gap-x-4">
              <span className="text-[clamp(72px,9vw,120px)] font-semibold leading-none tracking-[-0.06em]">
                $0
              </span>
              <span className="text-[18px] text-mute">to Postey. You pay Cloudflare:</span>
            </p>
            <dl className="mt-6 text-[17px]">
              {[
                ['Workers Paid plan', '$5 / month'],
                ['Emails included', '3,000 / month'],
                ['After that', '$0.35 per 1,000'],
                ['Inboxes, members, seats', 'Unlimited'],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between gap-4 border-t border-line py-4">
                  <dt>{k}</dt>
                  <dd className="text-right font-semibold">{v}</dd>
                </div>
              ))}
            </dl>
            <p className="border-t border-line pt-4 text-[15px] text-mute">
              For scale: 100,000 emails a month is about $39 in Cloudflare usage.
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function FaqSection(): ReactElement {
  return (
    <section
      id="faq"
      className="shell grid gap-10 pt-28 sm:pt-36 lg:grid-cols-[minmax(0,4fr)_minmax(0,7fr)]"
    >
      <H2>Questions</H2>
      <div className="faq">
        {FAQ.map(({ q, a }) => (
          <details key={q}>
            <summary>
              {q}
              <Plus className="h-6 w-6" />
            </summary>
            <p className="max-w-[40em] pb-7 text-[17px] leading-relaxed text-mute">{a}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** The launch film. The browser fetches nothing of it until it is opened. */
function FilmModal({ onClose }: { onClose: () => void }): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // A modal <dialog> brings Escape, the focus trap and focus return.
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label="Postey film"
      onClose={onClose}
      onClick={(e) => {
        if (e.target === e.currentTarget) e.currentTarget.close();
      }}
      className="m-auto w-[min(1100px,calc(100%-32px))] max-w-none overflow-hidden rounded-[28px] bg-black backdrop:bg-[#141416]/85"
    >
      <button
        type="button"
        onClick={() => ref.current?.close()}
        aria-label="Close"
        className="btn d absolute right-3 top-3 z-10 !w-11 !p-0"
      >
        <X />
      </button>
      <video
        src="/postey-film.mp4"
        poster="/postey-film-poster.jpg"
        controls
        autoPlay
        playsInline
        onEnded={() => track('film_completed')}
        className="block aspect-video w-full"
      />
    </dialog>
  );
}

/* ---------------------------------- page ---------------------------------- */

function Landing(): ReactElement {
  const [filmOpen, setFilmOpen] = useState(false);
  const openFilm = (): void => {
    setFilmOpen(true);
    track('film_play', { where: 'hero' });
  };
  return (
    <SiteChrome>
      {filmOpen && <FilmModal onClose={() => setFilmOpen(false)} />}
      <main>
        <Hero onFilm={openFilm} />
        <MailboxSection />
        <TeamSection />
        <SendSection />
        <AgentsSection />
        <SetupSection />
        <PricingSection />
        <FaqSection />
      </main>
    </SiteChrome>
  );
}
