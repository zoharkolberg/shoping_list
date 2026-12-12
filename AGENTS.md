# Agent instructions — Shopping List

## Project handoff
- At the start of each conversation read `PROJECT_STATUS.md` on main, reconcile it with current PRs and test runs, then resume from the recorded next action and the owner's latest message.
- The coordinating agent updates `PROJECT_STATUS.md` on main at each meaningful checkpoint during the conversation: new owner feedback or decisions, work started or paused, PR or branch changes, test results, blockers, merges and deployments. Record unfinished work even when code lives on a feature branch. Before ending the turn verify the published handoff matches the latest state.
- Maintain the file in Hebrew. Keep the current state and next action at the top, preserve important decisions in the dated history, link evidence and distinguish simulated tests, device tests and pending checks. Exclude credentials and personal test data. Read the latest revision before each edit and reconcile concurrent changes.

## Sources and scope
- Read `docs/shopping-list-design.md` and `docs/shopping-list-poc.md` before implementation. The 46 approved decisions are requirements. The design is version 0.10, subject to POC validation, not evidence that tests passed.
- Current phase: POC only. Implement one explicitly requested milestone at a time. Do not start the full MVP until the owner approves the POC results.
- Use Codex Web and its cloud environment with GitHub in `zoharkolberg/shoping_list`. The intended POC URL is `https://zoharkolberg.github.io/shoping_list/` and is pending verification. Production requires a dedicated origin.
- Keep documentation and implementation consistent. Flag contradictions, unsupported assumptions and proposed architecture changes for owner approval; do not silently change requirements.

## Architecture
- Static HTML, CSS, vanilla JavaScript ES modules, Hebrew RTL, mobile-first PWA. No backend, central database, framework or required build pipeline. Development-only tooling requires justification.
- GitHub Pages, Google Drive and Sheets (one spreadsheet per list), Google Identity Services token model, Google Picker, IndexedDB and Service Worker/Cache API. Use static JSON catalogs. Separate POC and production Google Cloud projects.
- Local-first: atomically persist local edits and outbox operations before acknowledging local save. Support offline list creation and reopening. Permit offline duplication only for lists owned by the current account. For shared lists, check applicable Google permissions online before duplication. Retain unsynced operations across restarts.
- Poll active lists every 10 seconds and sync after edits; no required closed-app sync. Use field-level updates, three-way comparisons, deferred conflicts, quantity/unit as a logical pair, stable UUIDs and verification of uncertain writes. Do not claim exactly-once writes or perfect conflict detection. Undo deletion window: 5 seconds.

## Security and privacy
- Minimal scopes: drive.file, openid, email. No broader scopes or paid services without approval. Tokens in memory only; no client secrets, personal data, tokens, passwords or test account addresses in commits or logs. Public client IDs and restricted Picker API keys only when configured by owner.
- Bind tokens and local records to the correct account; enforce Google capabilities, explicit-email sharing only, no public-link sharing. After confirmed full revocation, hide the list from normal UI, stop synchronization, retain pending operations as blocked until explicit resolution, and prevent full-list duplication. Document offline revocation limitations. If distinct spreadsheets have the same list_id, block writes to all affected files and report the conflict. Leave file selection, merging and deletion out of automatic recovery. No analytics or external error reporting.
- Use safe DOM text rendering, validate remote schema and inputs, RAW writes for user text. Cache static app assets only, not API responses or tokens. No independent local encryption in MVP; warn of pending changes before explicit logout data deletion.

## Testing and workflow
- Use synthetic data only. Never access real lists, change Google Cloud settings, or share files without explicit approval. Do not claim real API or iPhone tests passed unless actually performed.
- Run relevant automated tests available in the cloud and provide manual steps for OAuth, two-account sharing, iPhone and offline tests. Test the POC on macOS and a real iPhone. Test Android before officially releasing Android support. Record unexecuted tests as NOT RUN, and record PASS/FAIL/BLOCKED and sanitized evidence after attempting a test. Prioritize duplicate creation, uncertain writes, row identity and concurrency risks.
- Keep changes small and reviewable. Work on a task branch and open a pull request. The project owner granted standing authorization on 12 December 2026 to merge and publish future project changes without asking for separate approval. Do not overwrite unrelated files or install unnecessary dependencies.
- At task completion report changed files, test commands and actual results, remaining risks/blockers, and next suggested milestone. Explain user-facing guidance in Hebrew.
