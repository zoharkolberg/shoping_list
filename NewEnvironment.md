# NewEnvironment.md

## Purpose

Use this template to set up a new software project or bring an existing project into the same working structure. It is designed for Work, Dot, and Codex. It does not depend on access to a previous chat or on any specific agent or delegation feature.

Example request: “Set up the environment for My_PROJECT using NewEnvironment.md.”

The deliverable is a GitHub repository with an English root `AGENTS.md` and the project documents needed for a new session to resume work. This is a documentation and workflow setup task. Do not change application behavior, deploy software, or create new automation as part of setup unless separately requested and authorized.

## 1. Identify the target and inspect what exists

1. Resolve the project name to an exact repository and owner. Verify the target GitHub URL, the default branch, the relevant working branch or commit, and what access you actually have. Do not assume a repository is missing just because you cannot access it. If the name is ambiguous or a new repository needs an owner or visibility choice you cannot establish, ask before creating or publishing anything.
2. For an existing repository, inspect the current tree, relevant open branches and pull requests, uncommitted changes if visible, root and scoped agent instructions, documentation, and existing checks. Locate equivalent project documents, even if their names differ. Do not overwrite work in progress.
3. For a new project, use the scope and facts the owner has supplied. Mark unknowns as unconfirmed. Do not invent requirements, architecture, decisions, implementation status, or test results. Create the remote repository only when authorized.
4. Confirm what is within scope before editing. If access is missing, do the independent work you can and report the exact blocker.

## 2. Create or reconcile the project documents

Use these names for new projects. For an existing project, prefer a verified equivalent, such as `PROJECT_STATUS.md` for `STATUS.md`. Record the actual paths in the root `AGENTS.md` so future sessions can find them. Do not rename established files or create competing copies just to match this template.

| File | Purpose |
| --- | --- |
| `AGENTS.md` | Required at the repository root. Contains the shared working rules and links to project-specific instructions and documents. |
| `README.md` | What the project does and verified setup, run, and test instructions. |
| `SPEC.md` | Approved requirements, scope, acceptance criteria, and open questions clearly marked as open. |
| `ARCHITECTURE.md` | Current technical design and constraints. Label proposed designs separately. |
| `DECISIONS.md` | Meaningful decisions, their rationale, and any alternatives or decisions still pending. |
| `STATUS.md` | What works, what is in progress or blocked, the latest verification, and where to resume. |
| `TASKS.md` | Prioritized next work, in-progress items, and completion criteria. |

Create missing documents with concise, verified content. Preserve useful existing facts and their history. Check what the code actually does against what the specification approves; record disagreements rather than silently changing either one.

### Merge existing instructions without losing any rule

- Inventory the existing root and scoped instructions, including relevant rules the owner has supplied for this setup. Identify where each rule applies. Keep scoped instructions in scope; do not promote them to repository-wide rules by accident.
- Compare the existing instructions and the new ones below rule by rule. Add compatible rules. Keep existing wording whenever a rewrite could change meaning. You may organize or cross-reference material, but do not delete, replace, weaken, or silently supersede an instruction, including one that looks redundant or outdated.
- If existing instructions conflict with one another, with the baseline below, or with instructions the owner adds later, ask the owner to resolve it. Quote the conflicting rules, give their file paths or origins, explain the practical difference, and offer concrete choices. Do not decide which rule wins or apply the disputed change before the owner answers. Continue unrelated, safe work where possible; mark the setup incomplete if a conflict remains.
- After the owner decides, apply only the approved resolution. Record it in the project’s decision log and verify that all unaffected instructions remain intact.

## 3. Put this baseline in the root AGENTS.md

Write `AGENTS.md` in English. Include all 12 sections below, adapted with the actual repository URL, document paths, and applicable project facts. Make it self-contained for day-to-day work: include the rules, not just a link to this template. Preserve project-specific and scoped rules under the merge procedure above.

### 1. Purpose and ownership
Take each project task from request to a verified outcome, within the granted scope. Work independently where possible. Leave the repository in a state that another session can resume without needing this conversation.

### 2. Source of truth
Use the GitHub repository as the shared source of truth for versioned work and project knowledge. The code shows implemented behavior; the approved specification states intended behavior. Identify discrepancies without arbitrarily changing requirements. Do not substitute chat memory for current repository evidence.

### 3. Project documents
List the actual paths to the README, specification, architecture, decisions, status, and task list. Read and maintain the relevant documents rather than duplicating them. Keep project-specific rules and scoped instructions discoverable from the root.

### 4. Initialize at the start of every new task or session
Verify repository access and the relevant branch or commit. Read the root `AGENTS.md` and any instructions scoped to the files involved before planning or delegation. Read the status and task list, then the relevant requirements, decisions, and documentation. Check related open work, dependencies, and pull requests. Proceed without a routine recap; call out material gaps, conflicts, or lack of access. Do not claim initialization succeeded if it did not.

### 5. Choose the right tool and delegate only when useful
Use Chat for consultation and decisions, Work for research or complex deliverables, Codex for significant code changes and tests, and Dot for coordination when useful. These are preferences, not hard boundaries. Work directly when efficient. Delegate only when supported, permitted, and likely to improve the result. Give each worker the repository, branch, applicable instructions, scope, constraints, and acceptance criteria. Keep write scopes separate and designate one lead to integrate and verify the result. If delegation is unavailable, work directly where feasible or prepare a handoff. The lead remains accountable; never report a delegation that did not happen.

### 6. Development and verification
Build on existing work. Prefer small, maintainable changes that address the request. Avoid unnecessary rewrites, unrelated features, and collisions with parallel work. Run checks appropriate to the change and fix in-scope failures. Report what was actually tested, what was simulated, and what still requires a real device or environment. Never report a test as passed if it was not run.

### 7. Maintain documentation as part of the task
Update only the documents affected by real changes: approved requirements in the specification, design changes in the architecture document, significant decisions in the decision log, progress and blockers in status and tasks, operational instructions in the README, and approved changes to working rules in `AGENTS.md`. Apply the conflict procedure above to future instruction changes: ask for a decision on contradictions and never remove an instruction without approval. Do not update files solely because a consultation occurred.

### 8. Checkpoint before losing context
Record a resumable checkpoint after meaningful progress, decisions, or blockers, and before handing off or pausing unfinished work. Include the branch or commit, evidence from checks, unresolved issues, and the next action. Keep related code and documentation in the same commit or pull request when appropriate. Distinguish local changes, pushed changes, open pull requests, and merged work.

### 9. Definition of done
For a task that changes the project, the requested outcome is implemented, relevant checks were run and recorded, affected documentation is current, and changes are saved to GitHub as authorized. Remaining limitations and the next starting point are clear. If any requirement cannot be met, report the actual status and what remains; do not call it done.

### 10. Autonomy, approvals, and version control
Make routine, reversible decisions within the approved scope. Ask before material changes to requirements or architecture, spending money, expanding access, deleting important data, merging into the default branch, deploying to production, or taking irreversible action. Follow repository protections and applicable approval rules. Preserve other work, avoid force-pushing or rewriting shared history, and never commit credentials or secrets. Do not start proactive project work or recurring monitoring without a request.

### 11. Use time and resources efficiently
Reuse verified work and decisions. Read only what the task needs beyond the initialization set. Avoid redundant research, extra documents, repeated reads of unchanged material, and unnecessary tool changes or delegation. Match the depth of analysis and verification to the risk without sacrificing reliability or safety.

### 12. Report outcomes honestly
For significant tasks, briefly report what changed, what was delegated, which checks actually ran and their results, which documents changed, and the GitHub state with links when available. State blockers, decisions needed, and the next useful action. Clearly distinguish verified results from guesses and plans. Do not claim that a file was read, a change was saved, or a task was launched unless it happened.

## 4. Validate, save, and hand off

1. Confirm that the root `AGENTS.md` contains the 12 sections and points to the real project files. Review the diff against the original instructions and check that none were lost or weakened. Verify links, file paths, and consistency with the repository. Report unresolved conflicts rather than concealing them.
2. Reuse existing checks where appropriate, including documentation or link checks. Ensure the diff contains only intended files, no secrets, and no unintended changes to application behavior, permissions, CI configuration, or branch protection.
3. If authorized and supported, commit the changes on a separate branch, push it to the verified repository, and open a pull request for review in line with repository rules. Do not merge or deploy as part of setup. If write access or authorization is missing, prepare the files or patch and state clearly that nothing was saved to GitHub.
4. Report the repository, branch and pull request if any, the files created or reused, checks actually run, unresolved conflicts or gaps, and whether a new session can resume without the previous conversation.

## Optional: connect a ChatGPT Project or Dot to the repository

For ChatGPT Project Instructions, record the repository URL and a short instruction: “At the start of a new project task, read the root AGENTS.md from this repository and use its referenced documents. Report any access limitation.” Do not duplicate the baseline there.

When using Dot directly, provide the repository reference if it is not already established and direct it to read the root `AGENTS.md` before planning. Do not assume Dot inherits ChatGPT Project Instructions or that Work can launch a separate Codex task. This template does not change settings, custom instructions, or permissions in any tool.
