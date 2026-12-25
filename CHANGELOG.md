# Changelog

Platform releases only: what a self-hosted instance receives when it updates.
Work on postey.app itself (landing page, docs, deploy wizard, operator admin)
ships separately and is not listed here.

## Unreleased

## 0.0.69 - 2026-12-25

### Fixed

- Delivery tracking now covers every active domain, not just the one picked at install. Updating turns it on for the domains that were missed, so their emails move from Sent to Delivered and their bounces are recorded.
- The Delivery tracking step on a domain's page says what is lost while it is off, and links to the update that turns it on.
- Updating no longer brings back an install domain you deleted.

## 0.0.68 - 2026-12-25

### Added

- Folders: Inbox, Starred, Snoozed, Sent, Drafts, Scheduled, All mail, Spam and Trash. Trash and Spam empty themselves after 30 days.
- Archive, star, snooze, delete, report spam and mark as unread, for one email or many at once, each with Undo.
- A new composer: formatting, attachments, Cc and Bcc, reply all, forward, signatures, templates, and drafts that save as you type.
- Undo send (off, 5, 10, 20 or 30 seconds) and schedule send.
- Search through the full text of every email, with `from:`, `to:`, `subject:`, `has:attachment`, `is:unread`, `in:`, `after:` and `before:`.
- Contacts: people you email are added by themselves and fill in as you type. Import from Gmail, Outlook or Apple Contacts (.csv or .vcf).
- Filters, blocked senders, and auto-reply with dates.
- Keyboard shortcuts. Press `?` to see them.
- Preview pictures, PDFs and text files without downloading them.
- A Mailboxes page listing every address and who can open it.
- Light and dark mode, and a layout for phones.
- Choose between the list and the email side by side, or a full-width list.

### Changed

- The dashboard has a new design.
- Your existing mail is sorted into the new folders when you update.
- The menu has three parts: your mail, App email (email log, templates, suppressions, API keys, webhooks, MCP) and Admin (domains, mailboxes, members).
- Webhook endpoints must use https. `http://localhost` still works for development.
- Email that goes to Trash or Spam on arrival no longer calls your webhooks.

### Fixed

- A new instance can only be claimed with its setup code. Before, an instance deployed without one could be claimed by whoever opened it first.
- When a sending limit is reached partway through an email with Bcc, the copies that weren't sent now say so.
- A crafted sign-in link could send you to another site after you signed in.

## 0.0.67 - 2026-12-04

### Fixed

- Switching between conversations in the inbox is much faster. A conversation starts loading as soon as you point at it, so it usually opens instantly, and opening the one already on screen no longer reloads it.
- Opening unread mail no longer reloads the whole conversation list; the row and the unread counts update in place.
- The server loads a conversation with fewer database round trips, and no longer waits to mark mail read before answering.

## 0.0.66 - 2026-12-04

### Fixed

- Received mail with a header built to be slow to decode can no longer tie up the inbound worker: the mail parser is updated to a version that reads such headers in linear time.
- Oversized or deeply nested request bodies can no longer exhaust a worker's memory during validation (zod and Hono security updates).
- The dashboard's mail sanitizer is updated to DOMPurify 3.5.1, which closes several bypasses reported upstream.

### Changed

- API validation errors are worded slightly differently (for example "Invalid email address" instead of "Invalid email"). The response shape, `{ "error": "field: message" }`, is unchanged.

## 0.0.65 - 2026-11-18

### Changed

- The inbox fills the whole area beside the sidebar instead of sitting in a card with a margin around it.
- In the sidebar, each domain under All mail is a row of its own with its addresses beneath it. Its plus button adds an address on that domain.
- The inbox list has two tabs, All and Unread. The Awaiting reply tab is gone; conversations still carry their "awaiting reply" label.
- Removing an address is done from the domain's Mailboxes tab only. The remove button in the inbox is gone.

## 0.0.64 - 2026-11-17

### Changed

- The Sending group in the sidebar is now called Transactional Email.
- Overview, Emails, Templates and Suppressions have the same new look as Domains and Members: the larger page header, pill buttons, status badges and cards. Overview shows its four figures in one card and its chart uses round steps. A single email's page has a proper header and is the same width as the other pages.
- Templates, Suppressions and the email log explain themselves when empty, with a button for the first step where there is one.
- Buttons, tables, cards and status badges are restyled everywhere, so API keys, Webhooks and the MCP server page pick up the new look too.

## 0.0.63 - 2026-11-17

### Changed

- A domain's page has tabs: Sending, Receiving and Mailboxes. Each tab's dot shows where it stands, the page opens on the tab that needs you, and the tab is in the link. The page is now as wide as the other pages.
- Mailboxes tab: every address on the domain with who can open it. Add an address or remove one right there, without going to the inbox.
- Sending and Receiving show what happens next beside their Cloudflare steps, and links to what to do once they are on.
- Members has the same new look as Domains. Each person is a row with their role, what they can open and their status. Adding a member starts with who they are, an employee or an admin, and asks only for what that needs. A person's panel says what each action does before you press it.

## 0.0.62 - 2026-11-17

### Changed

- Domains has a new look. The list shows each domain with its Sending and Receiving status and what is left to do, with a proper empty state for a new instance. A domain's page is now two cards, Sending and Receiving, and each holds everything about itself: its Cloudflare steps while it needs setup, then its facts. Receiving lists the addresses with who can open each, so the separate Mailboxes section is gone. A card says so the moment it turns on.
- Every terminal command on a domain's page now uses `cf`, Cloudflare's own CLI. Delivery tracking no longer needs wrangler.
- Delivery tracking is a row on the Sending card with its own Set up link, and only appears once sending is on.

### Fixed

- A default From address has to be on the domain itself. Before, any address was saved and then failed when a send used it.
- "Send a test email" on the Receiving card is hidden while sending is off (the test is a send from the domain), and a refused test now shows why.
- Adding a domain is only possible once the name is a full hostname.
- A domain that no longer exists shows "This domain isn't here any more" instead of loading forever.
- An archived domain no longer offers to set up receiving, whose Cloudflare steps it couldn't show.

## 0.0.61 - 2026-11-17

### Changed

- The pages before sign-in have a new look: sign in, first-time setup, joining from an invite, choosing a new password, and the page for a link that no longer works. Each says what it's for and what happens next. Password fields have a Show button, and first-time setup asks you to confirm your password.
- The sidebar has a new look: hand-drawn icons in calm colours, mailboxes hanging off All mail on a tree line with each domain as a caption, an Admin or Member tag beside the logo, and a coral card above your account when an update is out. The account menu has the same items as before, restyled to match.

## 0.0.60 - 2026-11-13

### Added

- Members: invite people to your Postey. A member is an employee with their own mailbox (like sam@yourdomain.com) and signs in with it; the invite and any password-reset link go to their personal email. Members see only their own mail and the shared inboxes you give them, never your domains, email log, templates, suppressions, webhooks or settings. A member's own mailbox is private from admins too: it isn't in the admin inbox or email log, admin API keys and MCP can't read it or send from it, and no webhooks fire for it. Admins manage everything else, and there is always at least one.
- Shared inboxes: on a domain's page, pick which members can open an address like support@. They reply as that address, every reply shows who sent it ("kai@… replied"), and taking access away works instantly.
- Inbox keys: members can create API keys for AI clients that read and reply to their mail through the Replies API and the MCP server (five inbox tools), for all their mailboxes or just one. Inbox keys can't send new email or reach anything else, and stop working when the member is paused or removed.
- Members page: invite (with a copyable link when the email doesn't arrive), send a new invite or a password-reset link, make admin, pause and resume, remove. Pausing or removing signs the person out everywhere at once.
- Change password, for everyone, from the account menu. Invite and reset pages ask for the password twice.
- The email log shows who sent each message from the dashboard or an inbox key.

## 0.0.59 - 2026-10-06

### Changed

- The inbox says "Awaiting reply" instead of "Your turn" for conversations where the last message is theirs, on the filter tab, the list and the open conversation. Conversations you answered last say "waiting on them".

## 0.0.58 - 2026-10-06

### Changed

- The Domains list is quieter: each domain shows Sending and Receiving as plain words (On, Off, Needs setup, Checking…, Not working), and only a domain that needs something gets a second line saying what to do, like "One step left: send its mail to Postey in Cloudflare". Archive, unarchive and delete moved to the domain's own page, and the list filters are now Active and Archived.
- Domain status reads the same on the list and a domain's page, and setup steps say "Add … to Email Sending" instead of "Onboard".

## 0.0.57 - 2026-10-06

### Added

- A Refresh button on the Domains list re-runs every domain's checks right away.

### Changed

- A domain's page is one column now. Everything left to do in Cloudflare, for sending and receiving alike, is a single checklist with each step's status on its row; only the step that needs you is open. One Dashboard / Terminal switch covers the whole page, and what already works is listed below the checklist.

## 0.0.56 - 2026-10-06

### Added

- Every Cloudflare step on a domain's page now has a Dashboard / Terminal switch. Terminal shows ready-to-copy commands for Cloudflare's new `cf` CLI (in beta), including steps that had no command before: Email Routing on a subdomain, pointing the catch-all at Postey, and per-address routing rules. Delivery tracking still uses wrangler. Your choice is remembered in this browser.

## 0.0.55 - 2026-10-01

### Fixed

- The sign-in page no longer reloads itself in a loop when you're signed out, which made signing in impossible in 0.0.54.

## 0.0.54 - 2026-09-27

### Fixed

- Two API keys scoped to different domains creating the same template slug at the same moment can no longer overwrite each other's template; the second gets 409.
- An email too large for Cloudflare (bodies and attachments over 4.5 MiB) is refused with 422 before anything is stored, instead of failing after its row and files exist, and request bodies over 12 MB are refused with 413 before being read.
- One "sender not verified" answer from Cloudflare no longer stops a whole domain: it goes back to pending only after three within ten minutes.
- Searching suppressions and the email log treats `%` and `_` literally.
- An API key's "last used" time is written at most once a minute, instead of on every request (twice per MCP tool call).
- Nightly backups no longer contain the password hash or webhook signing secrets. After restoring from a backup, set a new password and rotate each webhook's secret.
- Sessions are stored as hashes, end after 7 days without use (30 days at most), and use a `__Host-` cookie. Signing out everywhere also closes open live-inbox connections. Existing sign-ins carry over.
- Two sign-ups racing on a fresh instance can no longer both create an operator.
- The dashboard API refuses requests a browser marks as coming from another site, reads included, so another site can't trigger a domain check or mark a thread read.
- Unknown domain ids, a non-numeric page cursor and a damaged stored body now get a clear error or an empty result instead of a server error.
- Instance details (Cloudflare account id, instance name, version) are shown only to a signed-in dashboard.
- Inbox pages no longer skip mail received in the same millisecond as the last row of the previous page.
- Replies in long threads match the send they answer more reliably: the newest references are checked first.

- Sending from the Inbox can't send twice on a double click or a retried request: each email and reply carries a key, and a repeat returns the first send. A send whose tab closes mid-way still finishes and records its outcome instead of staying "sending".
- Received mail joins a thread, and its reply webhook carries the `message_id` it answers, only when that send went out from the receiving domain and the mail comes from one of its recipients. Before, anyone holding a sent email's Message-ID could attach mail to that thread.
- The webhooks page no longer loads every endpoint's signing secret: the list shows the start of each, and the full secret is fetched when you reveal or copy it.
- Sending an email or creating an address and then moving to another page no longer pulls you back to the Inbox when it finishes.
- The Inbox's Unread and Your turn counts show only when every conversation is loaded, so they can't read 0 while older unread mail waits on the next page.

- Emails stuck in "sending" (their request stopped before Cloudflare's answer was recorded) are marked failed with `E_STUCK` overnight, so they leave the Overview's in-flight count and the log says what happened. They may have been sent, so a retry with the same Idempotency-Key answers 409 `outcome_unknown` instead of sending again; a delivery event that arrives later still sets the real status.
- An email whose every recipient was rejected by Cloudflare now shows as rejected instead of staying "sent", and a send whose recording failed still picks up its delivery outcome.
- Delivery events that fail every retry go to a dead-letter queue (`<instance>-events-dlq`) instead of being dropped, so a database outage no longer loses bounces and complaints. Takes effect with the next update from postey.app.
- The same inbound message delivered twice at the same moment is stored once, not twice with two webhooks.
- An attachment that fails to store fails the whole message, so the sending server retries it, instead of storing the mail without it. Mail with more than 20 attachments keeps the first 20 and logs the rest.
- A hostile HTML-only email can no longer tie up the inbound worker for minutes: tag stripping is linear, snippets read only the start of the HTML, and messages over Email Routing's 25 MB limit are refused before parsing. The inbound worker also gets a 60-second CPU limit with the next update from postey.app.
- The live inbox reconnects as soon as you're back online or return to the tab, even after giving up while offline, and refreshes the inbox on every reconnect so mail that arrived meanwhile appears.
- Server errors carry a request id in the response, the log line and the dashboard's error message, and all three workers send their logs to Workers Logs (with the next update from postey.app), so a failure can be looked up after it happened.

- The Destroy dialog covers the whole page. It used to be clipped inside the sidebar; it now also keeps keyboard focus inside and closes with Escape.
- The Inbox shows an error with a Try again button when the list can't load, instead of saying there's no mail.
- A page that fails shows an error in place of that page, and the sidebar keeps working. If the dashboard was updated while a tab was open and a page's file is gone, the tab reloads once to pick up the new version. Unknown paths show a not-found page.
- A half-written reply is kept when you open another conversation or another page, and closing the tab with an unsent reply asks first.
- The email log's search, date range, domain and template filters are in the URL, so going back from an email returns to the same filtered view, and a filtered view can be shared.
- Signing in after a session expires returns you to the page you were on. A server or network error no longer signs you out; it shows the error with a way to retry.

- Sign-in throttling can no longer be bypassed by sending many guesses at once: each attempt is counted before the password is checked. Limits now apply per IP and per email from each IP, so someone who knows your email can no longer lock you out of your own dashboard from elsewhere.
- The dashboard sends security headers: a Content-Security-Policy (scripts only from the dashboard itself, forms can't post elsewhere, nothing can embed the dashboard in a frame), plus X-Frame-Options, X-Content-Type-Options and Referrer-Policy on pages and API responses. Instances pick up the page headers with the next update applied from postey.app.
- Received emails can't load remote images before you choose Show images through CSS tricks (image-set and escaped url() forms), and image-map links in an email open in a new tab instead of replacing the dashboard.
- Line breaks are refused (422) in the subject, the from name, custom header names and values, attachment filenames and tags, so a value can't start a new header. A template variable that puts a line break into the subject is refused too, and reply subjects fold any line breaks from the received mail's subject.
- BCC recipients stay hidden when every To address is suppressed. Before, the BCC list was sent as the visible To list, so each BCC recipient saw the others. Now CC stands in for To when there is one; with only BCC left, each recipient gets their own copy addressed to them alone.
- Mail to your inbox addresses is no longer bounced when the database has a brief error. The address lookup used to treat any error as "no such address" and send a permanent rejection; it now fails temporarily so the sending server retries.
- Retrying a send with the same Idempotency-Key while the first request is still sending now returns 409 (code `concurrent_idempotent_requests`) instead of 200. Before, the retry reported success even if the first attempt then failed, and nothing was sent. The same applies to replies.
- A reply whose body couldn't be stored is marked failed, so retrying it sends it. Before, it stayed in "sending" and retries reported success. Failure-status writes are also retried once, so a database error there can't leave a send stuck.

### Changed

- Emails filtered by status (the API's `?status=` and the email log's status filter) are served from a new index, and two indexes that newer ones made redundant are removed. The update applies both.

- API errors use Resend's shape, so Resend SDKs read them: `{ statusCode, name, message }`, with `name` such as `validation_error`, `missing_api_key`, `invalid_api_key` or `rate_limit_exceeded`. The text stays in `error` and Cloudflare's code in `code`, so existing clients keep working.
- `GET /api/emails` and `GET /api/replies` page through everything: they answer `{ object: "list", has_more, data }`, take `?limit` up to 100, and page back with `?after=<last id>` (or forward with `?before=`). Before, only the newest 50 were reachable. The MCP `list_emails` and `list_replies` tools take `after` too.

- The email log's status counts and the Overview's 7-day breakdown, both refreshed every 30 seconds, are answered from a new index instead of reading every email in the date range. Opening a webhook's delivery history and deleting a webhook no longer scan the whole delivery log. The update applies the indexes automatically.
- Opening a long conversation (in the Inbox, the API or over MCP) reads at most 50 message bodies instead of up to 100, and shows the newest 50 messages across both directions without gaps.
- Removing an inbox address, turning receiving off or deleting a domain stops new mail for it immediately, then deletes stored mail in bounded batches, so a large inbox no longer makes the request fail. Anything left is finished overnight and doesn't show in All mail meanwhile.
- Old history is pruned nightly after the backup: event timelines on emails older than 90 days and webhook delivery history older than 30 days. The emails themselves are kept.
- The email log no longer drops the pages you've loaded and reloads every 5 minutes.
- The live inbox connection sends a small keep-alive that the server answers without waking up, so a dropped connection is noticed and reconnected instead of silently stopping updates.

- Webhook requests carry `Postey-Timestamp` and `Postey-Signature-V2`, an HMAC-SHA256 of the timestamp and the body. Verify it and reject timestamps older than 5 minutes, and a captured request can't be replayed later. `Postey-Signature` (body only) is still sent, so existing receivers keep working; the verification snippets on the Webhooks page use the new header.
- Template variables are HTML-escaped in the HTML part, so a value like a user's name can't inject links or markup into mail from your domain. Use `{{{name}}}` (triple braces) where a variable holds HTML you trust. Subject and text are unchanged.

## 0.0.53 - 2026-09-27

### Changed

- The Inbox list is easier to scan. Filter tabs show All, Unread or Your turn, with counts. Conversations are grouped by day. Each row shows who wrote, a your turn / waiting / sent label, how many messages the thread has, and (in All mail) which address it came in on.
- Threads read like Gmail. Messages sit flat on the page: ones you've read fold to a single line, and a long middle folds behind a count you click to expand. The newest message and anything unread stay open, and new messages carry a New tag. Attachments show as tiles, with thumbnails for images.
- Reply opens the composer in place under the thread, and Cmd/Ctrl+Enter sends. Open in email log and Suppress sender sit in a toolbar that stays in view while you scroll.

## 0.0.52 - 2026-09-24

### Changed

- Faster lookups as your history grows. Seven new indexes cover queries that used to scan whole tables: matching delivery events to their email, the suppression check on every send, threading replies, the inbox list, and the Overview's in-flight count. The update applies them automatically.
- Most dashboard pages load faster. The domain list is a plain database read everywhere it fills a dropdown. Only the Domains page still asks the server to move setup along, which takes DNS lookups and can send the verification and test emails. A domain's page checks every 5 seconds while its setup is moving, slows to once a minute when nothing changes, and pauses in background tabs.
- The dashboard downloads less. Each page is its own file, so the first load is about a third smaller (158 → 110 KB gzipped), and the email sanitizer loads only with the Inbox.
- Webhook retries are durable. Each webhook event is queued and retried up to 4 times over about 12 minutes (after 30 s, 2 min and 10 min), and every outcome is logged. Before, retries had to finish within about 30 seconds of the request, and a slow endpoint could leave no log entry. Each request now carries a Postey-Event-Id header that stays the same across retries, so receivers can drop duplicates. Needs the update from postey.app, which adds the queue binding; until then, webhooks deliver as before.
- Threading a received reply takes one database query instead of up to ten.

### Fixed

- Mail to unsubscribe@ on your domains no longer adds the sender to the suppression list. The sender address of an email is easy to fake, so anyone could stop your mail to any address, for every domain. Postey never hands out that address, so no real unsubscribes are lost. Suppressions it already added stay listed with the reason "unsubscribe"; remove any you don't recognise.
- Received emails can no longer draw over the dashboard. Positioning styles are removed from their HTML, and the message is clipped to its own box. Remote images stay hidden until you choose Show images, so opening an email doesn't tell the sender you read it. Image links to Postey's own dashboard address are dropped unless they are the message's own inline attachments.
- Nightly backups of tables over 5 MB failed every night, while the Overview still showed a fresh backup. R2 needs every upload part except the last to be the same size, and the parts are now cut exactly. A backup with any table missing is now shown as incomplete on the Overview.
- The Resend-compatible API paths at the root (/emails, /replies, /mcp, ...) skipped the API key check and failed on every call. They now need a key like /api/... and work with Resend SDKs pointed at the send worker.
- A send that Cloudflare accepted is never reported as failed any more. Before, a database error right after the send marked it failed, and the caller's retry sent it a second time. The same applies to replies and to email sent from the dashboard.
- Delivery events are applied all or nothing. A failure halfway through used to leave the event marked as seen, so its retry skipped it and a hard bounce could go unsuppressed.
- An inbound email that fails to store is no longer bounced permanently. Cloudflare treats that rejection as final, so a brief database error lost the mail for good. A webhook error after the mail is stored no longer bounces it either, so the sender doesn't resend and create a duplicate.
- Reusing an Idempotency-Key with a different payload is refused with 409 invalid_idempotent_request, as Resend does. Before, it replayed or re-sent the first request under the new content's name.
- Two retries of a failed message arriving at the same moment no longer both send. Recipients are rebuilt on retry, so someone suppressed since the first attempt doesn't hold the message in "queued" forever.
- An email with some suppressed recipients now reaches "delivered" once everyone else has it. The suppressed ones used to hold it at "sent" forever.
- When Cloudflare refuses a send to several recipients because one of them is on its suppression list, the API answers 422 and says no one received it. It used to answer 200.
- Rate-limit, daily-limit and upstream errors no longer fire an email.failed webhook. The caller is expected to retry, so receivers used to see failed and then sent.
- `?limit=-1` (or any non-number) on list endpoints no longer returns every row.
- Replies from the API and MCP (reply_to) use the same delivery path as sends. They accept an Idempotency-Key (MCP: idempotency_key), so an agent retrying after a timeout sends once, and they respect domain-scoped suppressions.
- Replies go to the sender's Reply-To when they set one. Contact forms and help desks send from noreply@ with the customer in Reply-To, and replies used to go to noreply@. This covers the dashboard, the API and MCP.
- A follow-up to earlier received mail, or a reply-all, now joins that conversation instead of starting a new one.
- Mail to support+billing@ lands in support@ when there's no exact support+billing@ address.
- A sending server that redelivers the same message (same Message-ID) no longer creates a duplicate in the inbox.
- A forged X-Postey-Probe header no longer makes real mail vanish. Only Postey's own recent test emails are dropped.
- Delivery events that arrive without Cloudflare's message ID are matched on recipient and subject only when exactly one email fits, so a templated subject can't land on the wrong message.
- Form errors in the dashboard read like "slug: use lowercase letters, numbers and hyphens" instead of "[object Object]".
- Attachments with non-ASCII names (简历.pdf) download. They used to fail with an error.
- Opening the Inbox no longer marks the newest conversation read by itself. Mail is marked read when you open it.
- The Inbox can load older conversations, and long threads show their newest 50 messages instead of their first 50.
- The email log no longer skips emails sent in the same millisecond at a page boundary. While you're paging back through older emails, it stops refreshing every loaded page every 15 seconds.
- Two setup checks running at once can no longer both send the verification or test email.
- Turning receiving off on a large inbox deletes files in batches and never removes a message row before its files are gone.
- Dialogs behave: focus moves into a dialog when it opens, stays inside while you Tab, and returns to where it was when it closes. Escape closes only the topmost thing - a dropdown inside a dialog, then the dialog. Dialogs no longer take on the look of the table row that opened them.
- Pressing Escape in the template editor no longer throws away your work. With unsaved changes, both Escape and Cancel ask first, and Escape inside the code editor (to close its suggestions) doesn't close the editor at all.
- The dialog showing a new API key only closes with Done. The key is shown once, and a stray click outside or Escape used to lose it.
- Dropdowns stay open while you scroll their own list, and work with the arrow keys.
- A page whose data failed to load says so, with a Try again button, instead of showing "No templates yet" or "Not found".
- An expired session takes you to sign in instead of filling every page with "Unauthorized".
- An email's page keeps its status current while delivery events arrive (for up to 10 minutes after sending).
- Deleting a domain refreshes the sidebar's inbox addresses, and the key and template lists, right away.
- The dashboard works on a phone: the sidebar becomes a menu, the Inbox shows the list or one conversation with a way back, and the template editor stacks its panels.
- Sending from the Inbox opens the conversation you just started, and closing a half-written email asks before discarding it.
- Suppressions search waits until you pause typing and keeps the list on screen while it loads. It also says when only the newest 200 are shown.
- Live inbox updates stop retrying after a few failed connections instead of trying every 30 seconds forever.
- Turning receiving off no longer gets stuck on "Working…" when counting the domain's mail fails. It asks you to type the domain name instead.
- Smaller fixes: confirmations for Archive and Unarchive no longer show a trash icon. The Sending overview's "Last 14 days" label, which looked like a button but wasn't one, is gone. "Sent today" says it counts the UTC day.
- Sign-in is rate limited. After 10 wrong passwords for an email, or 20 from one IP address, within 15 minutes, sign-in answers "Too many sign-in attempts" without checking the password. A sign-in to an email that doesn't exist now takes as long as a wrong password, so response times don't reveal which emails exist.
- The dashboard API refuses write requests, and the live-inbox connection, from another site's pages, including a sibling subdomain of a custom domain.
- The account menu has "Sign out everywhere", which ends every session on every device. Expired sessions are removed nightly.
- Compose and reply attachments are size-checked before they're decoded, so an oversized upload is refused without using up the worker's memory.

## 0.0.51 - 2026-09-24

### Changed

- Each domain has its own page with two cards, Sending and Receiving. Each card lists only the steps you do in Cloudflare, and Postey's automatic checks (DKIM found, test email accepted, MX found, mail arrived) sit under the step they prove. The same page shows setup and, afterwards, how the domain runs. It replaces the setup checklist and the summary dialog.
- The Domains list has a Sending column and a Receiving column. Each says what that capability is doing or what your next step is, so a domain that already sends no longer looks unfinished while receiving is being set up.
- Adding a domain asks only for its name. Receiving is turned on and off in one place, the Receiving card, which also explains what it changes. An apex domain gets a warning there that Email Routing replaces its MX records.
- Every Cloudflare step is a numbered list of the exact buttons and fields, checked against the live dashboard. Email Sending onboarding is Zone plus a separate Subdomain field. Email Routing for a subdomain is under the zone's Settings, Subdomains, and never through Onboard Domain. The catch-all link opens the catch-all rule directly, with a step to check that it is Active.
- Delivery tracking is set up in the dashboard (Queues, Subscriptions, Subscribe to events, where Email Service lists your sending domains), so no zone ID is needed. The terminal command is still there as an alternative. Until events arrive, the step is marked optional rather than counting as unfinished setup.
- Receiving is proven by mail actually reaching Postey, not by a special probe. The inbound worker records when mail for each domain last arrived: Postey's test email, a real email, even spam. The domain's page shows that time, and receiving counts as on once anything has arrived. You can send the first email yourself, so receiving can be proven before sending is set up.
- Receiving is on exactly when a domain has inbox addresses. Set up receiving creates the address right away, instead of holding it until a probe landed, and the Inbox's New address works for every domain, with a note when its mail isn't reaching Postey yet. Addresses requested during setup on an earlier version are created by the update.
- Turn off receiving removes the domain's addresses and their stored mail, after showing how much will go. Mail to the domain is then rejected. Nothing in Cloudflare changes, and turning receiving back on proves routing again.
- The receiving test email goes to your real address (support@, say) and is marked so the inbound worker drops it. A per-address routing rule is now enough: the old probe went to postey-probe+…@ and needed an extra rule plus Subaddressing. Postey sends at most four automatic test emails five minutes apart, instead of one every five minutes for as long as setup stayed unfinished. After that, Send a test email sends one on demand, and a domain that is already on can be re-checked the same way.
- The Email Routing check runs while sending is still being set up, so both can be done in one Cloudflare visit.
- A domain whose sends Cloudflare starts refusing shows as Stopped, with what happened, instead of looking like a domain that was never set up.
- Archiving a domain says that it stops sending only. Its inbox addresses keep receiving until you turn receiving off.

### Fixed

- Deleting a domain removes its inbox addresses, stored mail and attachments. They used to stay behind as orphaned rows and R2 objects.
- The sidebar no longer shows counts for API keys and templates.

## 0.0.50 - 2026-09-11

### Added

- Domain setup is one screen and one checklist. Add a domain with the first address you want (support@, say), and Postey reads public DNS as you type: whether it's a subdomain, whether its zone is on Cloudflare DNS, and whether the zone's catch-all is already in use. The checklist then lists every Cloudflare task for one visit, written for that domain's shape, and ticks each one by itself.
- Setup runs on the server. Once DKIM appears the account-proving send goes out, once Email Routing's MX appears the receiving probe goes out (again when you come back to the tab, at most every five minutes otherwise), and once the probe lands the address is created. Closing the checklist changes nothing; the row shows how far along it is and what it is waiting on.
- A copyable command subscribes each domain to delivery events. Cloudflare scopes these subscriptions to one sending domain, and the deploy wizard only ever subscribed the first, so domains added later never showed delivered or bounced.

### Changed

- The setup steps follow Cloudflare's current Email Service dashboard. Email Routing for a subdomain is added under the apex zone's Settings, Subdomains, not through Onboard Domain; the catch-all is one per zone and shared with the apex, which the steps now say; and CLI shortcuts use `npx wrangler@latest`, since older wranglers have no email commands.
- Links into Cloudflare land on the right page: this instance's account, and for zones Postey knows, the exact Settings or Routing rules tab. The old routing link opened a legacy zone picker. Needs an update from postey.app, which now tells each instance its account ID and name.
- DNS checks match Cloudflare's actual records: the sending SPF must include `_spf.mx.cloudflare.net`, MX records must point at `mx.cloudflare.net`, and a DKIM record must carry a real key. A wildcard null key (`*._domainkey TXT "v=DKIM1; p="`, which example.com publishes) used to count as onboarded.

## 0.0.49 - 2026-09-11

### Changed

- Activating a domain now proves it is onboarded in this instance's Cloudflare account: once the DNS records are found, Postey sends one email from `postey-verify@<domain>` to the signed-in user, and only Cloudflare accepting that send turns sending on. No token is involved; the send binding only accepts domains onboarded to the account that owns it. A refused send is shown in the wizard's Sending step with a Try again button, and Unarchive goes through the same check.
- The DNS gate for sending now requires the cf-bounce DKIM key rather than SPF or DKIM. A wildcard SPF record at the apex (`*.example.com TXT "v=spf1 ~all"`, a common anti-spoofing setup) answers for `cf-bounce` too and used to activate domains nobody onboarded; a wildcard cannot produce a DKIM key.

## 0.0.48 - 2026-09-11

### Added

- Domain setup is a wizard. Add a domain and it walks four steps: what the domain should do (sending is always on, the inbox is a choice), sending DNS with live checks while you onboard in Cloudflare, then the inbox path (Email Routing, catch-all, the self-probe, and the first address created right there). Every step can be left and resumed from the pills on the row, and the wizard lives in the URL so a Cloudflare detour or a reload lands on the same step.

### Changed

- No more "Verify & activate". A pending domain turns active by itself the first time the domains list sees Cloudflare's onboarding records; the button only ever re-ran that same check. Unarchive keeps its own confirmation.
- Domains is the dashboard's home page. The Overview was a sending dashboard that predates the inbox (send tiles, the emails-per-day chart, recent sends, needs-attention), so it now lives under Sending as its first item, at `/sending`, and only loads when someone goes looking for it rather than on every sign-in. `/` redirects to Domains.
- Inbox addresses in the sidebar show a pulsing dot for unread mail instead of a count. The list used to count every stored and every unread message per address on each load and on every arrival; it now asks only whether unread mail exists, answered from a new partial index over unread rows, so the cost no longer grows with the inbox. The stored-message total is fetched only when you go to remove an address.
- The sidebar no longer shows a count next to Emails. That badge was fed by the Overview payload, which counts every message of the last seven days on each dashboard load; with a busy instance the number was both costly and meaningless. Domains, Templates, API keys and Webhooks get counts instead (current domains, all templates, active keys, all webhooks), and the sidebar reads its badges from a new `GET /api/counts` that runs a handful of scalar counts over small tables.

## 0.0.47 - 2026-09-08

### Added

- Live inbox: open dashboard tabs refresh the inbox list, badges and the open thread the moment mail lands, over a WebSocket to a per-instance Durable Object. No polling, nothing stored.
- Nightly database backup: every table is exported as JSON lines into the instance's own R2 bucket under `backups/<date>/` at 02:00 UTC, with the last 14 days kept. The Overview shows when it last ran.

### Changed

- Conversations are stamped with their thread root (`thread_id`) at insert time and existing rows are backfilled, so the inbox list, `GET /api/conversations/:id` and the dashboard thread view are indexed reads instead of a recursive walk over reply links.

## 0.0.46 - 2026-09-07

### Added

- Account menu in the sidebar footer: check for updates against postey.app without leaving the dashboard, open the release notes, destroy the instance (a briefing of exactly what gets deleted, then the postey.app destroy wizard opens with the instance pre-filled), and sign out.
- Release notes are published with every release and shown on postey.app/changelog and in the update wizard as "what this update brings".

## 0.0.45 - 2026-09-07

### Changed

- Inbox addresses can only be created on a domain whose receiving path is verified (routing enabled and the self-probe delivered), so an address never exists that mail cannot reach.

## 0.0.44 - 2026-09-07

### Changed

- One sidebar for both capabilities: Overview and Domains on top, then Sending (Emails, Templates, Suppressions), Inbox (All mail and the addresses under it), and Integrations (API keys, Webhooks, MCP server). The product switcher and the separate Inbox theme are gone.
- Inbox addresses nest under All mail, grouped by domain.

## 0.0.43 - 2026-09-07

### Changed

- Each domain on the Domains page shows a Sending pill and an Inbox pill, and each pill opens its own setup modal with the checks for that capability.

## 0.0.42 - 2026-09-07

### Changed

- The Domains page has one "Active & pending" pill per domain instead of several status badges, follows a domain whose zone moved, and shows loaders while it fetches.

## 0.0.41 - 2026-09-07

### Changed

- Inbox list rows are tidier, and long threads fold their older messages.
- Suppressing a sender from the inbox asks for confirmation and shows exactly which address gets suppressed.
- The Suppressions page shows loaders instead of an empty flash while it fetches.

## 0.0.40 - 2026-09-07

### Changed

- The inbox thread pane opens every message, folds forwarded history, and shows who is in the conversation and whose turn it is.

## 0.0.39 - 2026-09-06

### Changed

- The inbox lists one row per conversation, threads on the full `References` chain, opens the newest conversation automatically, and shows skeleton loaders while it fetches.

## 0.0.38 - 2026-09-02

### Fixed

- Compose and reply with attachments failed with `E_VALIDATION_ERROR`.

## 0.0.37 - 2026-09-02

### Added

- Compose from the dashboard: a floating composer sends from any inbox address, with attachments, and the sent thread appears in the inbox list.

### Changed

- The inbox is a conversation view: whole threads render together with collapse and expand, in a plain mail-client layout.

## 0.0.36 - 2026-09-02

### Added

- `GET /api/conversations/:id` returns a whole exchange, sends and replies, in order, for any message id, and marks inbound messages read.
- The MCP server gains `get_conversation`.

### Changed

- `email.reply.received` webhooks carry the parsed text and the attachment manifest inline, so a receiver never needs a second call.

## 0.0.35 - 2026-09-02

### Added

- Agents can read inbound attachment content through the API and MCP tools.

## 0.0.34 - 2026-09-02

### Added

- Inbound attachments are stored and listed on each message, and image attachments referenced by the body render inline.
- The Domains page shows each domain's receiving status.

## 0.0.33 - 2026-09-02

### Added

- Webhook "Send test" delivers one signed sample event to the endpoint.

### Fixed

- Webhook event validation rejected `email.reply.received` when subscribing.

## 0.0.32 - 2026-09-02

### Added

- Verify receiving: an MX check proves Email Routing is enabled, and a self-probe proves mail reaches the inbound Worker end to end, without any Cloudflare token.

### Changed

- Only active domains are offered wherever a domain can be acted on (address creation, key, template, suppression and MCP scopes).

## 0.0.31 - 2026-09-02

### Changed

- Inbox messages render their HTML inline, sanitized, with quoted history folded behind a toggle.

## 0.0.30 - 2026-09-01

### Added

- The MCP server gains `reply_to`, so an agent can answer an inbound message from the address that received it.

## 0.0.29 - 2026-09-01

### Added

- Inbox addresses can be removed, and replies from the dashboard can be sent as HTML.

## 0.0.28 - 2026-09-01

### Added

- Inbox: mail sent to an address on your domain is received, threaded against the send it answers, and shown in the dashboard. Replies trigger the `email.reply.received` webhook, and agents read them with `list_replies` and `get_reply`.

## 0.0.27 - 2026-08-31

### Added

- Templates can send a test email to any address from the editor.

### Fixed

- The template preview no longer flickers while typing.

## 0.0.26 - 2026-08-31

### Added

- An MCP server tab with the connection details and the tool list.
- The domain verify modal explains each DNS record it checks, and the webhook page shows signature verification snippets.

## 0.0.25 - 2026-08-31

### Changed

- Sends are delivered inline in the request path and the API returns Cloudflare's real answer (200, 429 with `Retry-After`, 422, 502). The send queue is gone; only the events queue remains.
- The settings tab and quota modeling are removed: Cloudflare enforces the limits, so the dashboard no longer guesses at them.

## 0.0.24 - 2026-08-31

### Changed

- Webhooks are a table with a detail drawer that shows the deliveries log.

## 0.0.23 - 2026-08-31

### Changed

- Suppressions are a table with status filter chips.

### Fixed

- Filter dropdowns closed when clicking inside them.

## 0.0.22 - 2026-08-31

### Changed

- Creating keys, templates, domains, and webhooks happens in modals, and revoking a key asks for confirmation.

## 0.0.21 - 2026-08-31

### Changed

- The dashboard uses the Postey logo as its favicon.

## 0.0.20 - 2026-08-31

### Changed

- The template editor is full screen, and every code field uses the same light CodeMirror editor.

## 0.0.19 - 2026-08-31

### Changed

- Templates are created and edited in modals with a CodeMirror HTML editor.

## 0.0.18 - 2026-08-31

### Added

- A "How to send" modal with copy-paste snippets for the current key and domain.

### Fixed

- DNS verification reported a verified domain as pending in some cases.

## 0.0.17 - 2026-08-31

### Added

- Domains can be archived, and an info drawer shows each domain's records and status.

### Changed

- Destructive actions on domains ask for confirmation.

## 0.0.16 - 2026-08-31

### Changed

- Each email has its own detail page, and the email log's filters can be reset in one click.

## 0.0.15 - 2026-08-31

### Changed

- The sidebar footer is flat: the update notice is a link row and the avatar is an icon.

## 0.0.14 - 2026-08-31

### Changed

- The overview chart labels every day.

## 0.0.13 - 2026-08-31

### Added

- The Emails page has a filter bar with domain and status dropdowns, status chips, and cursor paging.

## 0.0.12 - 2026-08-31

### Added

- The Overview shows a daily send chart, delivery tiles, and a needs-attention list.

## 0.0.11 - 2026-08-31

### Changed

- Linen light theme with a rail sidebar.

## 0.0.10 - 2026-08-31

### Changed

- Cream and Neon Coral dashboard theme.

## 0.0.9 - 2026-08-27

### Added

- Delivery status comes from Cloudflare Email Sending event subscriptions, so the email log shows what actually happened to each message.

## 0.0.8 - 2026-08-25

### Added

- Copy-paste send snippets in the dashboard.

## 0.0.7 - 2026-08-25

### Changed

- API keys, templates, and suppressions are scoped per domain.

## 0.0.6 - 2026-08-25

### Added

- Attachments, Resend-compatible, stored in R2.

## 0.0.5 - 2026-08-25

### Added

- First release: self-hosted transactional email on Cloudflare with a Resend-compatible send API, domains with DNS verification, API keys, templates, suppressions, webhooks, and an email log.
