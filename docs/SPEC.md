# How Search Past works

Search Past lets you find a message, see what people said around it and narrow a search to that conversation.
Run `bun install` and then `bun run demo` to try it with fictional conversations.
[The demo](../scripts/demo.ts) builds a temporary SQLite index from [the fixture](../tests/fixtures/make-fixture-db.ts)
and serves it at [127.0.0.1:4819](http://127.0.0.1:4819/?q=coffee). It uses generated images and
ignores `SEARCH_DB`, so it can run without access to Messages, Contacts or a personal archive.
Press Ctrl+C to stop the server and remove the temporary files.

## Follow a search through the app

Try `coffee in:"Lab Group" from:ada`. Open the result and read the replies. Then remove `from:ada`
to see what other people in the group said about coffee.

1. [App.tsx](../web/src/App.tsx) keeps the text being typed separate from the committed filters.
   A 300 ms pause in typing updates the current history entry. Changing a filter adds
   an entry so Back can restore the previous search. [url-state.ts](../web/src/url-state.ts) handles
   serialization and browser navigation.
2. [useSearch](../web/src/hooks/useSearch.ts) starts a request for the committed filters. It keeps
   the previous results visible while the new request runs. It aborts obsolete requests and checks
   a sequence number before accepting a response, including responses from **Load more**.
3. [The parser](../server/query-parser.ts) extracts a full-text expression for `coffee`, a conversation
   title filter for `Lab Group` and a sender filter for `ada`. It also produces warnings and labels that
   let the UI explain how it interpreted the query.
4. [The search handler](../server/search.ts) combines those filters with the controls beside the search
   box, counts matches, selects a page of IDs and fetches the text snippets for that page.
5. [Results](../web/src/components/Results.tsx) displays the snippets. The client splits the returned
   text at highlight markers and wraps matching spans in `<mark>`. React renders the text directly.
6. Opening a result loads [conversation context](../server/context.ts) around the selected message.
   [The context panel](../web/src/components/ContextPanel.tsx) anchors that message, shows reactions
   on their targets and lets you load earlier and later messages.

## Query language

| Try | What it matches |
| --- | --- |
| `coffee espresso` | Both words in the same message |
| `"see you at 5"` | The tokens in that order, next to each other |
| `coff*` | Tokens beginning with `coff` |
| `coffee OR tea` | Either word |
| `coffee -espresso` | Coffee without espresso |
| `from:ada` | Messages sent by a matching person |
| `with:ada` | Either direction in conversations involving that person |
| `from:me`, `from:them` | Sent or received messages |
| `in:"Lab Group"` | A conversation whose title contains the phrase |
| `is:group`, `is:direct` | Group chats or direct conversations |
| `has:image`, `has:video`, `has:audio`, `has:attachment`, `has:link` | Messages with the specified content |
| `service:sms`, `service:imessage` | Messages on that service |
| `after:2024-01 before:2024-03` | January and February in the selected time zone |
| `on:2024-03-10` | One local calendar day, including daylight saving transitions |

Whitespace means AND. An explicit `OR` binds more tightly, so `a b OR c` means `a AND (b OR c)`.
Parentheses change the grouping. Fields apply to the whole query. Multiple sender or service filters
allow any listed value. Each `with:` or `in:` filter must match. The UI shows a warning when it cannot
apply an operator, such as an exclusion inside an OR group.

[Name folding](../shared/fold.ts) handles capitalization and accents consistently for queries and
indexed names. The server treats `after:` as inclusive and `before:` as exclusive. It resolves calendar
boundaries in the client's IANA time zone with [tz.ts](../server/tz.ts). Each date range intersects
the range selected in the UI. The API uses Unix seconds, with zero reserved for unknown dates.

## SQLite schema and query plans

[The schema](../scripts/schema.ts) defines the tables and indexes for the optional importer.
The demo fixture creates a compatible version 3 database. [The server](../server/db.ts) opens its
index read-only and checks that it can read the schema.

- `contacts` links a person to one or more `handles`, such as a phone number and an email address.
  A handle can also exist without a matching contact. The UI calls either kind of selection a party.
- `chats` and `chat_participants` describe conversations and their participants. A message without a
  chat can still match its associated handle.
- `messages` stores text, timestamps, sender information and links to replies and reactions.
  `attachments` stores metadata separately, so an image-only message can match a filter.
- `messages_fts` is an FTS5 index over the text of ordinary messages. It excludes reactions and system
  events. `message_count` includes those events, while `searchable_count` reflects the default search.
- `meta` carries the schema version, build information and aggregate counts for the current index.

The parser quotes terms before constructing FTS5 expressions. For a query containing only exclusions,
the search handler removes IDs that match the excluded expressions. This also lets messages with no
indexed text pass a negative filter.

The handler chooses a plan based on the filters. With full-text terms, FTS5 finds candidates and
the other filters narrow them. A text-only search can count matches directly in `messages_fts`.
For a party filter without text, the server separately scans messages by chat and by handle in date
order. It limits each side, combines them and removes duplicate IDs before selecting the page.
The count includes all chat matches and only the handle matches outside that set.

Search results use relevance or date order with the message ID as a tie-breaker. For a query without
full-text terms, relevance falls back to newest first. The server computes highlights for page IDs
only and caches exact counts per open database handle. Conversation pages use a different cursor,
`(date, id)`, to avoid skipping messages that share a timestamp.

## HTTP API

The local server accepts GET and HEAD requests. [Shared types](../shared/api-types.ts) define the
response shapes, and [the router](../server/app.ts) validates request parameters.

| Endpoint | Purpose |
| --- | --- |
| `/api/health` | Check the index version, build time and date range |
| `/api/stats` | Populate the empty state with counts and frequent contacts |
| `/api/parties?q=ada` | Find contacts and unmatched handles |
| `/api/parties?keys=c:1,h:2` | Restore selected labels from URL keys |
| `/api/chats?q=lab`, `/api/chats/:id` | Find conversations and resolve conversation titles |
| `/api/search?q=coffee&limit=10&offset=0` | Return results, total, parsed query, applied sort and elapsed time |
| `/api/messages/:id/context` | Open a window around a result |
| `/api/chats/:id/messages` | Load an earlier or later page in a conversation |
| `/api/attachments/:id/thumb`, `/api/attachments/:id/full` | Request a preview by attachment ID when available |

## Data boundaries and tests

The demo and API tests use generated records. [The optional importer](../scripts/build-index.ts)
has a separate path for local archives. It reads a database snapshot, matches contacts, decodes
message text and replaces the index after the build finishes. The demo skips that path.

Queries appear in browser history. Use invented examples when sharing links or screenshots.
Keep databases, generated previews, personal paths and local measurements out of commits.

Run `bun test` for the parser, API, importer and browser state tests. The fixture covers direct
and group messages, multiple handles for one person, missing attachments, reactions, replies and
time-zone boundaries. Run `bun run typecheck` to check the shared API types against the browser and server code.
