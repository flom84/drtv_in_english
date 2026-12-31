# AGENTS.md

Orientation for AI agents working in this repo.

## What this project is

**DRTV in English** — a Manifest V3 browser extension (Chrome + Firefox) that injects
translated English subtitles into DR's own DRTV player.

The extension is the entire product:

- Content script hooks DR's subtitle button on `dr.dk/drtv/*`.
- Background service worker sniffs the Danish `.vtt`, batches cues, calls the user's
  chosen LLM provider, and streams English cues back.
- English cues are appended to a native `TextTrack` on DR's `<video>`.
- Per-user API key in `chrome.storage.local`. Per-episode translation cache in
  IndexedDB.

No backend, no Docker, no media handling. DR's player handles playback.

## Repo layout

```
manifest.chrome.json
manifest.firefox.json
build.mjs                 # esbuild → dist/chrome and dist/firefox
package.json
tsconfig.json
src/
  background/             # service worker: vtt-sniffer + vtt-parser + translator
  content/                # menu + track injector
  options/                # provider/key form
  shared/                 # types, episode-id helpers, storage wrapper
icons/
```

## Key files to read first

1. [`README.md`](README.md) — what's shipped, what's deferred, how to load in each
   browser
2. `manifest.chrome.json` / `manifest.firefox.json` — permissions and entry points
3. `src/background/` — service worker, VTT sniffer, parser, translator
4. `src/content/` — DR-player DOM hooks and the three-way Off/Dansk/English menu

## Common commands

| Task                     | Command             |
| ------------------------ | ------------------- |
| Install deps             | `npm install`       |
| Build (chrome + firefox) | `npm run build`     |
| Watch / rebuild on save  | `npm run watch`     |
| Typecheck                | `npm run typecheck` |
| Run tests                | `npm test`          |
| Lint source and tests    | `npm run lint`      |
| Check formatting         | `npm run format:check` |
| Package for stores       | `npm run package`   |

## Working on changes

- Make surgical changes in `src/`; keep background, content, options, and shared code
  separated by their existing responsibilities.
- Add or update focused tests in `tests/` for behavioral changes. Prefer the smallest
  test command covering the change, then run `npm run typecheck` and `npm run build`.
- Preserve MV3 behavior across Chrome and Firefox. Do not add telemetry or send API
  keys or subtitle content to endpoints other than the provider selected by the user.
- Never commit build output in `dist/` or unpacked store trees in `package/chrome/` or
  `package/firefox/`.

- When writing something intended for human consumption, (comment, commit message, reply to prompt) use as few words as possible. Pick every word meticulously to reduce the volume to a strict minimum. Be down to the point. Less is more.

- Avoid superlatives and praise. Stop telling me I am absolutely right. Give me the cold hard truth.

- Avoid magic numbers and strings by extracting recurring or meaningful values into descriptive constants (const) or enums. Keep self-explanatory, one-off values inline to avoid clutter. If a value comes from a spec (e.g. HTTP 200 OK), use a constant regardless.

- Reduce code indentation. Avoid Arrow Anti-Pattern. Leverage early return and continue.

- Keep function names short. Less than 30 characters.

- Use enums instead of booleans for function parameters.

- Let the reader of the code breathe. Add empty lines between logical blocks of code. Add a small, to the point, comment to explain *what* the block does and *why*. Use examples when possible. Propose ASCII drawings to explain complete systems.

- Treat member visibility changes as a breaking design shift. Keep all fields and functions private unless external access is strictly required by the design. Prompt the user for explicit approval before changing any access modifier from private to internal or public.

- Program to levels of abstraction. Lower-level mechanics (e.g., raw hardware I/O, sector parsing, direct socket streams) must be encapsulated in a dedicated driver/abstraction layer. Expose clean, high-level APIs to the rest of the application so calling code works with domain concepts, not raw implementation details.

- Don't touch blocks of code unrelated to the feature you implement. e.g. Don't add comments to a block of code if you did not create it or modify it. As much as possible try to minimize the number of changed lines when implementing a feature.

- Strictly adhere to the layered boundary hierarchy: each layer may only communicate with its immediate neighbor directly below it. Never "punch holes" through layers (e.g., controllers or UI components must never directly call database queries, raw hardware drivers, or low-level network clients; always route through the intermediate service/abstraction layer).

- Always use {}, even on a one-line "if" statement.

When you write a commit message, follow these 7 rules:
Rule 1: Separate the subject line from the body with a single blank line.
Rule 2: Limit the subject line to 50 characters (72 is the absolute hard limit).
Rule 3: Capitalize the first letter of the subject line.
Rule 4: Do not end the subject line with a period.
Rule 5: Use the imperative mood in the subject line (e.g., "Fix bug," "Add feature," 
        not "Fixed" or "Adds"). Test formula: It must complete the sentence: "If applied,
        this commit will [your subject line here]".
Rule 6: Wrap the body text manually at 72 characters to prevent Git formatting issues.
Rule 7: Use the body to explain what and why vs. how. Assume the code explains the how;
        the message must explain the context and reasoning. 


- If the prompt indicates that a bug is being fixed, don't write the fix right away. First write the test. Observe it failing. Then write the fix. And observe the test passing.

## Build artifacts: `dist/` vs `package/`

- **`dist/`** is throwaway build output (gitignored). `npm run build` writes the
  unpacked extensions to `dist/chrome` and `dist/firefox`; `npm run package` also drops
  store zips in `dist/`. **Load `dist/` for dev** (Load unpacked / Load Temporary
  Add-on).
- **`package/`** holds the _committed_ store artifacts only: `package/zips/` (the exact
  zips submitted to the stores), `package/assets/` (screenshots), `package/submission/`
  (listing text, permission justifications, source-submission notes).
- **Do NOT commit `package/chrome/` or `package/firefox/`** — those unpacked build trees
  are gitignored. They used to be committed and drifted out of sync with `dist/`,
  causing "fixed it but it's still broken" confusion (a stale tree was being loaded).
  Build to `dist/`; copy zips into `package/zips/` for the release record.

## Updating the version

Bump the version in **`package.json` only**. It is the single source of truth:
`build.mjs` injects it into each manifest at build time (so the `"version"` field in
`manifest.chrome.json` / `manifest.firefox.json` is just a placeholder the build
overwrites) and uses it to name the zips.

Then run `npm run package` to rebuild and zip. This produces all three submission zips
in `dist/`:

- `drtv-in-english-chrome-<version>.zip`
- `drtv-in-english-firefox-<version>.zip`
- `drtv-in-english-source-<version>.zip` — raw source for Firefox AMO review (Mozilla
  requires it for bundled add-ons). Generated from the `SOURCE_ENTRIES` list in
  `build.mjs`; contains only raw source, never `dist/` output, so it satisfies AMO's
  no-machine-generated-source rule.

Copy all three into `package/zips/` (removing the previous version's zips).

After packaging, update **`CHANGELOG.md`** with the new version number and release date.
Commit all changes together before submitting to stores.

## Things to look out for

- **Lessons from prior iterations** (in git history):
    - single-attach path for the English menu
    - don't re-force user state on SPA navigation
    - autoplay must stay inside the user gesture
    - CRLF in VTT collapses to one cue if not normalised

  Re-deriving these costs hours.
- **DRM playback is fine.** Phase 0 confirmed native `TextTrack` works on Widevine
  episodes; no overlay renderer is shipped.
- **MV3 service worker lifetime.** Chrome terminates idle workers (~30s). Translation
  work is chunked into short batches; a port from the content script keeps the worker
  alive while a job runs.
- **API key never leaves the user's machine** except to their configured LLM endpoint.
  Don't add telemetry or remote endpoints without an explicit decision in the plan doc.

## What's no longer in this repo

The pre-extension stack (FastAPI backend, Vue 3 + hls.js frontend, yt-dlp resolver, HLS
proxy, Docker Compose, nginx, pytest suite, Python package, makefile) was removed when
we pivoted to the extension. Git history before that commit still has it.
