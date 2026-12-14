# Search past conversations

Search fictional messages by phrase, sender, conversation, date or attachment. Open a match to read the conversation around it, then return to the same spot in the results.

![A group search for coffee with the fictional conversation open beside four matches](docs/demo.png)

## Run the demo

Install [Bun](https://bun.sh/) and a recent Node.js release for Vite. From the repository root, run

```sh
bun install --frozen-lockfile
bun run demo
```

Open [the coffee search](http://127.0.0.1:4819/?q=coffee). The demo builds the React app, creates a temporary SQLite index from [47 invented messages](tests/fixtures/make-fixture-db.ts), and serves both the UI and API on your computer. It ignores `SEARCH_DB` and never opens your Messages or Contacts folders. Images are single-pixel placeholders.

## Try a search

| Query | What to look for |
| --- | --- |
| `coffee is:group` | Open the coffee order to see the replies and reactions in context |
| `from:ada "see you at 5"` | Match a phrase from a specific person |
| `cafe` | Find the accented spelling in “café” |
| `with:grace has:image` | See how the conversation handles a missing photo |

Press `/` to focus search. Use the arrow keys to move through matches, Enter to open a conversation and Esc to return. The URL keeps the query and filters, so you can bookmark a search. Search terms can appear in your browser history. Press Ctrl+C in the terminal to stop the server and remove the temporary demo data.

## How it works

- [React search state](web/src/hooks/useSearch.ts) keeps results visible during a new search. It cancels superseded requests and ignores late responses so an older query cannot replace a newer one.
- The [query parser](server/query-parser.ts) separates text from filters. The [SQLite search layer](server/search.ts) combines full-text matches with structured filters, orders ties by message ID and highlights matching text.
- The [conversation panel](web/src/components/ContextPanel.tsx) loads messages on either side of the selected match. It opens as a drawer on desktop and fills the screen on a phone.
- The [index builder](scripts/build-index.ts) shows how the original app processes a local macOS Messages snapshot. It is separate from the demo. The public repository includes a fictional dataset for the demo.

See the [technical guide](docs/SPEC.md) for the schema and API. Run `bun run typecheck` and `bun test` for the checks. Tests that require an external database skip when it is absent.
