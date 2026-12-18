import { run } from "./exec.ts";
import { ruleById } from "./rules.ts";
import type { EvidenceCard, ProbeResult, RunSummary, TodoItem } from "./types.ts";

export interface GithubInfo {
  nameWithOwner: string;
  owner: string;
  defaultBranch: string;
  viewer: string;
  visibility?: string; // "PUBLIC", "PRIVATE" or "INTERNAL"
}

export async function githubInfo(repo: string): Promise<GithubInfo> {
  const view = await run("gh", ["repo", "view", "--json", "nameWithOwner,owner,defaultBranchRef,visibility"], { cwd: repo, timeoutMs: 30_000 });
  if (view.code !== 0) throw new Error(`Not a GitHub repository I can see (gh repo view failed): ${view.stderr.trim()}`);
  const info = JSON.parse(view.stdout) as { nameWithOwner: string; owner: { login: string }; defaultBranchRef: { name: string }; visibility?: string };
  const user = await run("gh", ["api", "user", "--jq", ".login"], { cwd: repo, timeoutMs: 30_000 });
  if (user.code !== 0) throw new Error("gh is not signed in (run gh auth login)");
  return {
    nameWithOwner: info.nameWithOwner,
    owner: info.owner.login,
    defaultBranch: info.defaultBranchRef?.name ?? "main",
    viewer: user.stdout.trim(),
    visibility: typeof info.visibility === "string" ? info.visibility.toUpperCase() : undefined,
  };
}

// Pushes to the exact repository the owner check approved, never to whatever "origin" is.
export async function pushBranch(dir: string, gh: GithubInfo, branch: string): Promise<void> {
  const url = `https://github.com/${gh.nameWithOwner}.git`;
  const r = await run("git", ["push", "-q", url, `HEAD:refs/heads/${branch}`], { cwd: dir, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`git push failed: ${r.stderr.trim()}`);
}

export async function createPr(
  dir: string,
  gh: GithubInfo,
  branch: string,
  title: string,
  body: string,
): Promise<{ url: string; number: number }> {
  const r = await run(
    "gh",
    ["pr", "create", "--repo", gh.nameWithOwner, "--base", gh.defaultBranch, "--head", branch, "--title", title, "--body-file", "-"],
    { cwd: dir, timeoutMs: 60_000, input: body },
  );
  if (r.code !== 0) throw new Error(`gh pr create failed: ${r.stderr.trim()}`);
  const url = r.stdout.trim().split("\n").pop() ?? "";
  return { url, number: Number(url.match(/\/pull\/(\d+)/)?.[1] ?? 0) };
}

// The changed line closest to the flagged one, in the new file's numbering. GitHub only accepts
// review comments on lines that are part of the diff.
export function commentLine(diff: string, file: string, near: number): number | undefined {
  let inFile = false;
  let n = 0;
  let best: number | undefined;
  let context: number | undefined;
  for (const l of diff.split("\n")) {
    if (l.startsWith("diff --git ")) {
      inFile = false;
    } else if (l.startsWith("+++ ")) {
      inFile = l === `+++ b/${file}`;
    } else if (inFile) {
      const hunk = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (hunk) {
        n = Number(hunk[1]);
      } else if (l.startsWith("+")) {
        if (best === undefined || Math.abs(n - near) < Math.abs(best - near)) best = n;
        n++;
      } else if (l.startsWith(" ")) {
        context ??= n;
        n++;
      }
    }
  }
  return best ?? context;
}

function reviewComment(c: EvidenceCard): string {
  const rule = ruleById(c.ruleId);
  const out = [`**${c.title}** · ${c.cwe} · rule \`${rule.id}\` · risk ${c.risk.before} → ${c.risk.after}`, "", c.why];
  if (c.proof) {
    out.push("", `**The attack:** ${c.proof.attack}: \`${cell(c.proof.request)}\``);
    out.push(`- Before this change: ${probeCell(c.proof.before)}`);
    out.push(`- With this change: ${probeCell(c.proof.after)}`);
  }
  out.push(
    "",
    `**Proof:** \`${rule.testFile}\` failed on the original code (${c.red.failed} failing) and passes here (${c.green.passed}/${c.green.total}). ` +
      `Written by ${c.source === "grok" ? "Grok Build" : "the template fallback"}` +
      (c.oracle ? `, and it also passed patchproof's own test (${c.oracle.passed}/${c.oracle.total}).` : "."),
  );
  if (c.residualNote) out.push("", `> [!WARNING]\n> ${c.residualNote}`);
  return out.join("\n");
}

// One review with a comment on the changed line of each fix. Returns how many were posted.
export async function postReview(dir: string, gh: GithubInfo, number: number, cards: EvidenceCard[], productName: string): Promise<number> {
  const comments = cards.flatMap((c) => {
    const line = commentLine(c.diff, c.file, c.line);
    return line === undefined ? [] : [{ path: c.file, line, side: "RIGHT", body: reviewComment(c) }];
  });
  if (!comments.length) return 0;
  const payload = {
    event: "COMMENT",
    body: `${productName} review: one note on the changed line of each fix, with the attack before and after.`,
    comments,
  };
  const r = await run("gh", ["api", "--method", "POST", `repos/${gh.nameWithOwner}/pulls/${number}/reviews`, "--input", "-"], {
    cwd: dir,
    timeoutMs: 30_000,
    input: JSON.stringify(payload),
  });
  if (r.code !== 0) throw new Error(`could not post the line comments: ${r.stderr.trim().split("\n")[0]}`);
  return comments.length;
}

function fence(text: string, lang = ""): string {
  const safe = text.replace(/```/g, "ˋˋˋ");
  return "```" + lang + "\n" + safe.trimEnd() + "\n```";
}

export function prTitle(cards: EvidenceCard[]): string {
  return `Security: fix ${cards.length} verified finding${cards.length === 1 ? "" : "s"} (patchproof)`;
}

// Text inside a Markdown table cell.
function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/`/g, "'").replace(/\s+/g, " ");
}

function probeCell(r: ProbeResult): string {
  return `${r.exploited ? "🔴" : "🟢"} **${cell(r.status)}** · \`${cell(r.detail)}\``;
}

// The to-do list as tick boxes. Its text is patchproof's own, plus names and paths in code spans.
function todoSection(todo: TodoItem[], riskLeft: number): string[] {
  const out = ["", `### Still to do${riskLeft > 0 ? ` (${riskLeft} risk point${riskLeft === 1 ? "" : "s"} left)` : ""}`, ""];
  out.push("Merging this pull request does not finish the job. These steps need a person; tick them off as you go.");
  todo.forEach((item, i) => {
    out.push("", `**${i + 1}. ${item.title}**${item.risk ? ` · ${item.risk} risk point${item.risk === 1 ? "" : "s"}` : ""}`, "", item.why, "");
    for (const step of item.steps) {
      out.push(`- [ ] ${step.optional ? "*Optional.* " : ""}${step.text}`);
      if (step.command) out.push("", ...fence(step.command, "sh").split("\n").map((l) => `  ${l}`));
      if (step.note) out.push(`  > ${step.note}`);
    }
  });
  return out;
}

export function prBody(cards: EvidenceCard[], s: Omit<RunSummary, "prUrl">, finalChecks: string[], productName: string, todo: TodoItem[] = []): string {
  const out: string[] = [];
  out.push(`## ${productName}: ${cards.length} security fix${cards.length === 1 ? "" : "es"}, each proven by a test`);
  out.push("");
  out.push(
    `Every fix below comes with a regression test that **failed on the original code** and **passes with the patch**. The whole existing test suite, the type check and a rescan also pass, and every Grok-written fix also passed patchproof's own independent test for its rule. Detection is rule-based, and no LLM judges the result.`,
  );
  out.push("");
  out.push(`**Risk score: ${s.riskBefore} → ${s.riskAfter}**`);
  out.push("");
  out.push("| | Finding | Location | Fixed by | Proof |");
  out.push("|---|---|---|---|---|");
  for (const c of cards) {
    const sev = c.severity === "critical" ? "🔴" : c.severity === "high" ? "🟠" : "🟡";
    out.push(
      `| ${sev} | ${c.title} (${c.cwe}) | \`${c.file}:${c.line}\` | ${c.source === "grok" ? "Grok Build" : "template fallback"} | ${c.red.failed} failing → ${c.green.passed}/${c.green.total} passing |`,
    );
  }
  const proven = cards.filter((c) => c.proof);
  if (proven.length) {
    out.push("");
    out.push("### The attacks, replayed");
    out.push("");
    out.push("patchproof sent each attack to a local copy of this repository, once on the original code and once on this branch.");
    out.push("");
    out.push("| Attack | Before | With this PR |");
    out.push("|---|---|---|");
    for (const c of proven) {
      const p = c.proof!;
      out.push(`| ${cell(p.attack)}<br>\`${cell(p.request)}\` | ${probeCell(p.before)} | ${probeCell(p.after)} |`);
    }
  }
  const residual = cards.filter((c) => c.residualNote);
  if (todo.length) {
    out.push(...todoSection(todo, s.riskAfter));
  } else if (residual.length) {
    out.push("");
    for (const c of residual) out.push(`> [!WARNING]\n> **Action needed (${c.title}):** ${c.residualNote}`);
  }
  out.push("");
  out.push("### Final checks on this branch");
  for (const line of finalChecks) out.push(`- ${line}`);
  out.push("");
  out.push("### Evidence cards");
  for (const c of cards) {
    const rule = ruleById(c.ruleId);
    out.push("");
    out.push(`<details><summary><b>${c.title}</b>: <code>${c.file}:${c.lines.join(",")}</code> · ${c.cwe} · risk ${c.risk.before} → ${c.risk.after}</summary>`);
    out.push("");
    out.push(`**Why:** ${c.why}`);
    out.push("");
    out.push(`**Flagged line** (rule \`${rule.id}\`):`);
    out.push(fence(c.snippet, "ts"));
    if (c.proof) {
      out.push(`**The attack:** ${c.proof.attack}: \`${cell(c.proof.request)}\``);
      out.push(`- Before: ${probeCell(c.proof.before)}`);
      out.push(`- With the patch: ${probeCell(c.proof.after)}`);
      out.push(`- Try it on your own machine, with the app running locally:`);
      out.push(fence(c.proof.command, "sh"));
      out.push("");
    }
    out.push(`**Before the patch** (the new test fails):`);
    out.push(fence(c.red.lines.join("\n")));
    out.push(`**After the patch** (the new test passes):`);
    out.push(fence(c.green.lines.join("\n")));
    out.push(
      `**Also verified:** ${c.suite.summary}; ${c.typecheck.summary}; ${c.rescan.summary}` +
        (c.oracle ? `; patchproof's own independent test passed (${c.oracle.passed}/${c.oracle.total}), because Grok wrote both the fix and its test.` : "."),
    );
    out.push("");
    const label = (src: string) => (src === "planted" ? "planted bad patch (demo, put there on purpose)" : src);
    const tries = c.attempts.map((a) => `${label(a.source)} #${a.attempt}: ${a.ok ? "accepted" : `rejected (${a.reason})`}`).join("; ");
    out.push(`**Attempts:** ${tries}`);
    out.push("");
    out.push(fence(c.diff, "diff"));
    out.push("</details>");
  }
  out.push("");
  out.push(`---\nGenerated by ${productName} in ${(s.durationMs / 1000).toFixed(0)} s. Branch \`${s.branch}\`; one commit per finding.`);
  return out.join("\n");
}
