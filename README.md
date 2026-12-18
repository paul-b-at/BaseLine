# patchproof

patchproof is a defensive security agent for repositories you own. Deterministic rules find a flaw and point at the exact file and line. Grok Build then writes a regression test and a minimal patch for it. patchproof accepts the patch only when that test fails on the original code and passes on the patched code, the existing suite and the typecheck still pass, and a rescan comes back clean. Each accepted fix becomes one commit on a fix branch, and all of them go into one pull request built from JSON evidence cards. You review a proof, not a claim.

## The loop

For each finding, all findings in parallel:

1. **Scan.** A deterministic rule matches, with file, line and a redacted snippet. An LLM never decides what counts as a finding.
2. **Write.** Grok Build runs headless (`grok -p`), one call per finding, in that finding's own git worktree. It may only read and edit files: `Read, Write, StrReplace, Grep, Glob`. Shell and Execute are blocked, and so are web search and memory. Each call uses `grok-4.7` at low reasoning effort with a 60 s timeout and no retry. It writes the regression test and the patch.
3. **Allowlist and content checks.** A change to any file outside the finding's allowed files rejects the candidate, and so does a patch that writes the removed secret anywhere (a test, `.env.example`) or reaches for `child_process` or tokens.
4. **Red.** The new test runs alone on the unpatched code and must fail on an assertion. A test that passes, or crashes on an import error, is rejected.
5. **Green.** With the patch applied, the new test, the project's whole test suite, `tsc --noEmit` and a rescan must all pass.
6. **Independent oracle.** Grok wrote both the fix and its test, so a Grok patch must also pass patchproof's own test for the rule. That test checks only the core security property (no token is denied, an unknown origin is refused, an injection payload returns nothing, no key left in `src/`), so a correct fix that differs in details still passes.
7. **Fallback.** If Grok's attempts fail, a deterministic template fix goes through the same checks. The evidence card records which one was accepted.
8. **Record.** One JSON evidence card per finding: rule, CWE, file and line, redacted snippet, diff, red and green test output, and risk before and after.
9. **Commit and PR.** One commit per verified fix on a `patchproof/fix-<timestamp>` branch, never `main`. The combined branch is checked again, and then one PR opens with a body built from the cards.

## Why you can trust the result

- **Tests are the judge.** No model decides whether a finding is real or whether a fix works. A rule finds the problem, and tests plus a rescan confirm the fix.
- **Red before green.** A test that never failed on the vulnerable code proves nothing, so the red step is mandatory.
- **The model doesn't grade its own homework.** Grok's test must go red then green, and its patch must also pass patchproof's own oracle test.
- **Allowlist.** Each rule names the only files a fix may touch. A patch that wanders is rejected, however good it looks.
- **Template fallback.** Every rule has a deterministic fix that goes through the same checks, so the demo does not depend on a model call succeeding. The card always says whether Grok or the template wrote the fix.
- **Honest residual risk.** Removing a hardcoded key from the code does not revoke it. The secret fix keeps 3 of its 9 risk points, and the card and the PR say the key is still in git history and must be rotated.

## Guardrails and scope

- **Defensive only.** patchproof refuses any repo whose GitHub owner is not the signed-in `gh` user, and pushes only to that exact repository's URL.
- **Audits what is on GitHub.** With a PR, the run fixes a fresh `origin/main`, whatever is checked out locally.
- **Never pushes to `main`.** Fixes go to a new branch, and nothing is merged.
- **Grok is confined.** It works only inside the finding's worktree, with file tools only. No shell, no web, no memory, no subagents, and MCP tools are denied. Each worktree gets its own copy of `node_modules`, and the run is rejected if the real repository changes while Grok works.
- **Generated code runs with a stripped environment.** Tests run with only `PATH`, `HOME` and a few locale variables, never with tokens or API keys.
- **The dashboard is local.** It binds to `127.0.0.1`, checks the `Host` header, and runs only against the configured repo.
- **`reset` is the only destructive command.** It closes patchproof PRs and deletes `patchproof/fix-*` branches and leftover worktrees. The default branch is never touched.
- **Ctrl+C is safe.** It kills Grok and the test runners and removes the worktrees.

## Quick start

You need Node 24 or later (it runs TypeScript directly, with no build step), `git`, the GitHub CLI and Grok Build.

```sh
gh auth login
grok login

cd patchproof
npm install            # dev tools only: typescript and @types/node

# The target must be a local clone of a repo you own, with its dependencies installed.
# For the demo, fork leaky-shop into your account and clone it next to patchproof.
git clone https://github.com/<you>/leaky-shop ../leaky-shop
(cd ../leaky-shop && npm install)
```

`patchproof.config.json` holds every setting:

- `target`: the repo to audit, relative to patchproof (default `../leaky-shop`).
- `app.module` and `app.factory`: where tests import the app from (`src/app.ts`, `createApp`).
- `commands`: how to run the test suite, a single test file, and the typecheck in the target.
- `grok`: `enabled`, `model` (`grok-4.7`), `reasoningEffort` (`low`), `timeoutMs` (60000), `retries` (0) and `maxTurns`.
- `branchPrefix` (`patchproof/fix`) and `dashboardPort` (4317).

Commands:

```sh
node src/cli.ts scan [repo]                                   # findings and risk score; changes nothing
node src/cli.ts fix [repo] [--no-grok] [--no-pr] [--record <file>]
node src/cli.ts replay [file] [--speed N]                     # play back a recorded run
node src/cli.ts serve                                         # dashboard on http://127.0.0.1:4317
node src/cli.ts reset [repo]                                  # close patchproof PRs, delete fix branches, prune worktrees
```

`repo` defaults to `target` in the config. `--no-grok` uses template fixes only. `--no-pr` commits on the local fix branch without pushing.

## Running it from Grok Build

`.grok/agents/patchproof.md` is a Grok Build agent definition, and `grok inspect` lists it as a project agent. It tells Grok to map requests like "audit this repo" or "fix and open a PR" to the patchproof CLI, run the command, and report only what the CLI printed. It never edits files itself and never runs `git` or `gh`.

- **Interactive:** start `grok` in the patchproof folder and trust the folder when asked. Open `/agents`, pick `patchproof`, and type `audit this repo`.
- **By flag:** `grok --agent patchproof` is the documented flag. Grok Build 2.0.21's background service refuses it ("does not support --agent yet"), so on that version use one of the other two ways.
- **Headless, one shot (tested):** pass the agent's instructions as rules and give it only the shell and read tools. Asked to scan, Grok ran `node src/cli.ts scan`, reported the four findings and offered to fix them without changing anything:

```sh
grok -p "audit and fix this repo" \
  --rules "$(cat .grok/agents/patchproof.md)" \
  --tools Shell,Read,Grep,Glob --disable-web-search --no-memory
```

patchproof's own fix step is also a Grok Build workflow: `src/grok.ts` runs `grok -p` once per finding, with the tool lockdown above and `.cursor/rules/security-fixes.mdc` passed in with `--rules`.

## Running it from Cursor

- `.cursor/rules/security-fixes.mdc` says how to write a minimal, verifiable fix: test first at `test/security/<rule-id>.test.ts`, red on the unpatched code, allowed files only, no new dependencies, the Node 24 type-stripping rules, and the exact fix for each rule. Cursor attaches it when you edit matching files, and patchproof sends the same text to Grok on every fix, so one file steers both.
- `.cursor/rules/patchproof-architecture.mdc` applies to `src/**`. It covers the event contract, the verification order, and the guardrails that must not be weakened.

Grok Build also reads `.cursor/rules/*.mdc` on its own, so the same rules apply in a Grok session in this folder.

## Dashboard and replay

`node src/cli.ts serve` opens a dashboard on http://127.0.0.1:4317. In **Live** mode, **Run audit** starts a real run (Grok and the PR can be switched off) and streams the same events the CLI prints: findings, red and green results, evidence cards, commits, and the PR link. Each live run is recorded to `runs/last-live.jsonl`.

**Replay** plays back a recorded run at 1×, 2×, 4× or 10× speed. It is the fallback when the Wi-Fi fails, and it is always labelled "REPLAY — recorded run". It plays `runs/demo.jsonl` if that file exists, and otherwise `runs/sample.jsonl`. To keep a good run for this, record it with `node src/cli.ts fix --record runs/demo.jsonl`.

## Architecture

```
rules (deterministic) ──▶ engine ──▶ EngineEvent stream (src/types.ts)
                            │          ├─▶ CLI renderer      (src/cli.ts)
                            │          ├─▶ dashboard via SSE (src/dashboard.ts, public/)
                            │          └─▶ JSONL recorder    (src/recorder.ts) ──▶ replay (src/replay.ts)
                            └─ per finding, in parallel: git worktree ─▶ grok -p or template
                               ─▶ allowlist ─▶ red ─▶ green + suite + tsc + rescan ─▶ evidence card
                            └─ integration: one commit per card ─▶ final checks ─▶ gh pr create
```

The engine emits typed events, and the front ends only render them. There are no runtime dependencies: Node built-ins, `git`, `gh` and `grok`.

## 90-second demo

Beforehand: `node src/cli.ts reset` to clear the previous PR and branches, then `node src/cli.ts serve` and open the dashboard.

1. **0:00** "leaky-shop is a small Express API with four planted flaws, and I own it on GitHub."
2. **0:05** `node src/cli.ts scan`: four findings, each with file and line, risk 30. "Rules found these, not a model."
3. **0:15** Dashboard, Live, Grok on, Open PR on, **Run audit**. Four worktrees start, with four Grok Build calls in parallel.
4. **0:25** Point at one card as it goes red: the new test fails on the original code on an assertion. Then it goes green: the new test, the suite, the typecheck, the rescan and patchproof's own oracle test all pass.
5. **0:50** Point at each card's source label, "Grok Build" or "Template fallback". The PR body repeats it for every fix.
6. **1:05** Open the PR: one commit per finding on `patchproof/fix-…`, a body built from the evidence cards, and `main` untouched.
7. **1:20** Risk 30 → 3. "The 3 is the leaked key. It is still in git history, so it has to be rotated. We say so instead of pretending it is gone."
8. If the network fails at any point, switch to **Replay**. The banner says it is a recording.

## Limitations

- Four rules: hardcoded secret, admin route without auth, wildcard CORS and missing security headers, and string-built SQL.
- Tuned for Node, TypeScript and Express projects that test with `node:test` and export an app factory. The template fixes expect code shaped like leaky-shop's.
- The rules are regular expressions over the source, not a full static analyser. They miss flaws that span files, and they can be fooled.
- A fix is only as strong as its test. Red-to-green proves the test catches this flaw, not that the code has no others.
- patchproof does not rewrite git history or rotate keys. It tells you to.
- Live runs need network access for Grok and GitHub, and Grok must be signed in. Otherwise use `--no-grok` and `--no-pr`, or replay.
