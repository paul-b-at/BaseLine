# patchproof

**Tagline:** Security fixes that come with proof: every patch has a test that fails before it and passes after it.

**Links:** agent at https://github.com/paul-b-at/patchproof · demo target at https://github.com/paul-b-at/leaky-shop · example PR at https://github.com/paul-b-at/leaky-shop/pull/1

## Description

patchproof is a defensive agent that audits a GitHub repository you own and opens a pull request whose fixes are proven, not just proposed.

Deterministic rules find the flaws with exact file and line evidence: a hardcoded secret, admin routes without authentication, wildcard CORS without security headers, and SQL built from user input. No model decides what counts as a finding, or whether a fix works.

For each finding, Grok Build runs headless in its own git worktree, all four in parallel, with file tools only. It writes a regression test and a minimal patch. patchproof accepts the patch only if that test fails on the original code and passes with the patch, the existing suite, typecheck and rescan pass, and patchproof's own independent test for the rule passes too. A patch that touches other files or re-adds the secret is rejected. If Grok fails, a deterministic template fix goes through the same checks.

In our live run, Grok wrote all four fixes and the PR opened in 33 seconds. Each fix is one commit with an evidence card. Risk drops from 30 to 3, not 0, because the leaked key is still in git history and must be rotated.

It runs as a CLI, from Grok Build, or from a localhost dashboard with an offline replay.
