# Agent instructions — Shopping List

## Family architecture transition — 30 Dec 2026
Issue #49 is the owner-approved direction: preserve the existing UI and durable offline behavior, replace Drive/GIS/Picker with Firebase Spark / Firestore and anonymous authentication, one family space with link invitation. The Drive-specific architecture and security instructions below describe the current published pilot, not the target of the migration. Keep the existing product requirements unless explicitly superseded; the new proposed design and test gates are in the canonical design and POC docs. Until reviewed and explicitly authorized, do not deploy Firestore rules, merge, publish, enable billing, touch real lists or alter the live pilot. First milestone is an isolated authorization prototype; all list access remains denied. Keep updates in the task branch/PR, no writes to main.


## Project handoff
- At the start of each conversation read `PROJECT_STATUS.md` on main, reconcile it with current PRs and test runs, then resume from the recorded next action and the owner's latest message.
- The coordinating agent updates `PROJECT_STATUS.md` on the task branch and includes it in the pull request at each meaningful checkpoint: new owner feedback or decisions, work started or paused, PR or branch changes, test results, blockers, merges and deployments. Record unfinished work even when code lives on a feature branch. Before ending the turn, verify the checkpoint matches the actual state and link the task branch or PR if the checkpoint has not been merged. Do not write checkpoints directly to `main`.
- Maintain the file in Hebrew. Keep the current state and next action at the top, preserve important decisions in the dated history, link evidence and distinguish simulated tests, device tests and pending checks. Exclude credentials and personal test data. Read the latest revision before each edit and reconcile concurrent changes.

## Sources and scope
- Read `docs/shopping-list-design.md` and `docs/shopping-list-poc.md` before implementation. The 46 approved decisions are requirements. The design is version 0.10, subject to POC validation, not evidence that tests passed.
- Current phase: POC only. Implement one explicitly requested milestone at a time. Do not start the full MVP until the owner approves the POC results.
- Prefer Codex Web and its cloud environment for development in `zoharkolberg/shoping_list`. Work or Dot may coordinate and work on documentation. The intended POC URL is `https://zoharkolberg.github.io/shoping_list/` and is pending verification. Production requires a dedicated origin.
- Keep documentation and implementation consistent. Flag contradictions, unsupported assumptions and proposed architecture changes for owner approval; do not silently change requirements.

## Architecture
- Static HTML, CSS, vanilla JavaScript ES modules, Hebrew RTL, mobile-first PWA. No backend, central database, framework or required build pipeline. Development-only tooling requires justification.
- GitHub Pages, Google Drive and Sheets (one spreadsheet per list), Google Identity Services token model, Google Picker, IndexedDB and Service Worker/Cache API. Use static JSON catalogs. Separate POC and production Google Cloud projects.
- Local-first: atomically persist local edits and outbox operations before acknowledging local save. Support offline list creation and reopening. Permit offline duplication only for lists owned by the current account. For shared lists, check applicable Google permissions online before duplication. Retain unsynced operations across restarts.
- Poll active foreground lists every 30 seconds and sync on login, edits and pull-to-refresh; no required closed-app sync. Use field-level updates, three-way comparisons, deferred conflicts, quantity/unit as a logical pair, stable UUIDs and verification of uncertain writes. Do not claim exactly-once writes or perfect conflict detection. Undo deletion window: 5 seconds.

## Security and privacy
- Minimal scopes: drive.file, openid, email. No broader scopes or paid services without approval. Tokens in memory only; no client secrets, personal data, tokens, passwords or test account addresses in commits or logs. Public client IDs and restricted Picker API keys only when configured by owner.
- Bind tokens and local records to the correct account; enforce Google capabilities, explicit-email sharing only, no public-link sharing. After confirmed full revocation, hide the list from normal UI, stop synchronization, retain pending operations as blocked until explicit resolution, and prevent full-list duplication. Document offline revocation limitations. If distinct spreadsheets have the same list_id, block writes to all affected files and report the conflict. Leave file selection, merging and deletion out of automatic recovery. No analytics or external error reporting.
- Use safe DOM text rendering, validate remote schema and inputs, RAW writes for user text. Cache static app assets only, not API responses or tokens. No independent local encryption in MVP; warn of pending changes before explicit logout data deletion.

## Testing and workflow
- Use synthetic data only. Never access real lists, change Google Cloud settings, or share files without explicit approval. Do not claim real API or iPhone tests passed unless actually performed.
- Run relevant automated tests available in the cloud and provide manual steps for OAuth, two-account sharing, iPhone and offline tests. Test the POC on macOS and a real iPhone. Test Android before officially releasing Android support. Record unexecuted tests as NOT RUN, and record PASS/FAIL/BLOCKED and sanitized evidence after attempting a test. Prioritize duplicate creation, uncertain writes, row identity and concurrency risks.
- Keep changes small and reviewable. Work on a task branch and open a pull request. Obtain explicit, per-change owner approval before merging to the default branch or publishing. Treat a merge that triggers deployment as both a merge and a publication action; confirm approval covers both. Do not overwrite unrelated files or install unnecessary dependencies.
- At task completion report changed files, test commands and actual results, remaining risks/blockers, and next suggested milestone. Explain user-facing guidance in Hebrew.


## Shared working baseline

### 1. Purpose and ownership
Take each authorized request through verification and leave a checkpoint another session can resume without needing this chat.

### 2. Source of truth
Use this repository for versioned work and project knowledge. The code shows implemented behavior; the approved design specifies intended behavior. Flag discrepancies rather than rewriting requirements to match the implementation.

### 3. Project documents
- [README.md](README.md): overview and getting started; [POC README](poc/README.md) for manual setup and device validation.
- [Design](docs/shopping-list-design.md): specification, approved decisions, and architecture in one document. Do not duplicate these into separate files.
- [POC plan](docs/shopping-list-poc.md): staged tasks and acceptance criteria.
- [PROJECT_STATUS.md](PROJECT_STATUS.md): current status, evidence, decisions and next actions; keep it in Hebrew.
- [Test guide](tests/README.md): automated checks and the boundary between simulation and live verification.

### 4. Initialize each new task
Verify access and the relevant branch or commit. Read the root and any scoped agent instructions before planning or delegation. Read the current handoff and applicable sections of the design and POC plan. Check related PRs, dependencies, and test or deployment evidence. If sources differ, report the gap; do not use stale chat context to fill it.

### 5. Choose tools and delegate when useful
Prefer Codex Web for development; Work and Dot may coordinate and work on documentation. Where delegation is permitted and supported, assign bounded, non-overlapping work, give each worker the repository, branch, applicable rules and acceptance criteria, and have one lead integrate and verify. If delegation is unavailable, report that and prepare a handoff if needed. Do not report delegation that did not occur.

### 6. Development and verification
Prefer small, maintainable changes within the authorized milestone. Avoid unrelated features and rewrites. Reuse the existing checks and record simulated browser tests, live Google checks and physical-device tests separately. Do not access real lists or use non-synthetic test data.

### 7. Maintain existing documentation
Update the appropriate existing document when requirements, architecture, decisions, tests or implementation status actually change. Keep the canonical location for each topic. If instructions conflict, show the owner the text, file paths, practical difference and alternatives. Do not resolve the conflict, remove a rule, or apply the disputed change without an owner decision.

### 8. Checkpoint before handing off
After meaningful progress or a blocker, and before delegating or pausing unfinished work, record the branch or commit, evidence, remaining issues and next action. Distinguish local changes, pushed work, open PRs, merged changes and live deployments. Record handoff-only checkpoints on a task branch and in its PR; never write them directly to the default branch.

### 9. Definition of done
For changes to the project, verify the requested outcome, record actual results for relevant checks, update the affected docs, and record the GitHub state and the next starting point. Report incomplete checks, access limits and blockers rather than marking them complete.

### 10. Version control and authorization
Use a task branch and PR for changes. Obtain explicit owner approval for each merge or publication; do not treat the historical standing authorization as current. Do not broaden access, spend money, delete important data, or make significant requirements or architecture changes without approval. Never commit credentials or secrets. Do not start proactive project work or recurring monitoring without a request.

### 11. Work efficiently
Reuse verified evidence. After initialization, read the files needed for the task. Avoid duplicated documents, repeated tests that do not address the change, and splitting work more finely than needed.

### 12. Report outcomes honestly
Report what changed, actual checks and their limits, changed documents, branch and PR state, unresolved decisions and the next action. Distinguish simulated results from checks on physical devices. Use Hebrew for user-facing reports.
