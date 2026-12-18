# patchproof

**Tagline:** Security fixes that come with proof: every patch has a test that fails before it and passes after it.

**Links:** agent at https://github.com/paul-b-at/patchproof · demo target at https://github.com/paul-b-at/leaky-shop · example PR at https://github.com/paul-b-at/leaky-shop/pull/5

## Description

patchproof is a defensive agent that audits a GitHub repository you own and opens a pull request whose fixes are proven, not just proposed.

Deterministic rules find the flaws with exact file and line evidence: a hardcoded secret, admin routes without authentication, wildcard CORS without security headers, and SQL built from user input. No model decides what counts as a finding, or whether a fix works.

For each finding, Grok Build runs headless in its own git worktree, all four in parallel, with file tools only. It writes a regression test and a minimal patch. patchproof accepts the patch only if that test fails on the original code and passes with the patch, the existing suite, typecheck and rescan pass, and patchproof's own independent test for the rule passes too. A patch that touches other files or re-adds the secret is rejected. If Grok fails, a deterministic template fix goes through the same checks.

You don't have to take the tests' word for it. patchproof replays each attack against a local copy of the repo, before and after the patch: `' OR 1=1 --` returns the hidden product on the original code and nothing on the fixed code. The pull request opens with that table, and carries a review comment on the changed line of every fix.

You can also watch the checks say no. One switch plants a wrong SQL patch that looks like a fix, clearly labelled. patchproof rejects it on screen because its test passes on the vulnerable code, and then Grok writes the real one.

In four live runs today the PR opened in 33 to 48 seconds. Grok wrote all four fixes in three of them. In the fourth, its own test for one fix was broken, so patchproof rejected that patch and used the template fix. Each fix is one commit with an evidence card.

Risk drops from 30 to 3, not 0, because the leaked key is still in git history. patchproof does not stop there: the run ends with a "Still to do" checklist that names the commit where the key entered the history and lists the steps to cancel it, plus every setting the fixes now need.

It runs as a CLI, from Grok Build, or from a localhost dashboard with an offline replay. A `doctor` command checks GitHub, Grok and the network before a demo, and patchproof scans its own source clean.
