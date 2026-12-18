> **DRAFT.** Not yet submitted. Check the numbers against the final rehearsal before pasting.

# patchproof

**Tagline:** Security fixes that come with proof: each patch has a test that fails before it and passes after it.

## Description

patchproof is a defensive agent that audits a GitHub repository you own and opens a pull request whose fixes are proven, not just proposed.

Deterministic rules find four classes of flaw with exact file and line evidence: a hardcoded secret, admin routes without authentication, wildcard CORS with no security headers, and SQL built from strings. No model decides what counts as a finding.

For each finding, Grok Build runs headless in its own git worktree, all four in parallel. It may only read and edit files: no shell, no web, a 60-second timeout. It writes a regression test and a minimal patch. patchproof accepts the patch only if the test fails on the original code, then passes with the patch, and the existing tests, the typecheck and a rescan all pass. A patch that touches any file outside the finding's allowlist is rejected. If Grok fails, a deterministic template fix goes through the same checks, and the evidence card says which one was used.

Each fix becomes one commit with a JSON evidence card. The PR body is built from those cards. Risk drops from 30 to 3, not to 0, because the leaked key is still in git history and must be rotated.

It runs as a CLI, as a Grok Build agent profile, or from a localhost dashboard with an offline replay.
