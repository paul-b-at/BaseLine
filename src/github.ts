import { run } from "./exec.ts";
import { ruleById } from "./rules.ts";
import type { EvidenceCard, RunSummary } from "./types.ts";

export interface GithubInfo {
  nameWithOwner: string;
  owner: string;
  defaultBranch: string;
  viewer: string;
}

export async function githubInfo(repo: string): Promise<GithubInfo> {
  const view = await run("gh", ["repo", "view", "--json", "nameWithOwner,owner,defaultBranchRef"], { cwd: repo, timeoutMs: 30_000 });
  if (view.code !== 0) throw new Error(`Not a GitHub repository I can see (gh repo view failed): ${view.stderr.trim()}`);
  const info = JSON.parse(view.stdout) as { nameWithOwner: string; owner: { login: string }; defaultBranchRef: { name: string } };
  const user = await run("gh", ["api", "user", "--jq", ".login"], { cwd: repo, timeoutMs: 30_000 });
  if (user.code !== 0) throw new Error("gh is not signed in (run gh auth login)");
  return {
    nameWithOwner: info.nameWithOwner,
    owner: info.owner.login,
    defaultBranch: info.defaultBranchRef?.name ?? "main",
    viewer: user.stdout.trim(),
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

function fence(text: string, lang = ""): string {
  const safe = text.replace(/```/g, "ˋˋˋ");
  return "```" + lang + "\n" + safe.trimEnd() + "\n```";
}

export function prTitle(cards: EvidenceCard[]): string {
  return `Security: fix ${cards.length} verified finding${cards.length === 1 ? "" : "s"} (patchproof)`;
}

export function prBody(cards: EvidenceCard[], s: Omit<RunSummary, "prUrl">, finalChecks: string[], productName: string): string {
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
  const residual = cards.filter((c) => c.residualNote);
  if (residual.length) {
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
    out.push(`**Before the patch** (the new test fails):`);
    out.push(fence(c.red.lines.join("\n")));
    out.push(`**After the patch** (the new test passes):`);
    out.push(fence(c.green.lines.join("\n")));
    out.push(
      `**Also verified:** ${c.suite.summary}; ${c.typecheck.summary}; ${c.rescan.summary}` +
        (c.oracle ? `; patchproof's own independent test passed (${c.oracle.passed}/${c.oracle.total}), because Grok wrote both the fix and its test.` : "."),
    );
    out.push("");
    const tries = c.attempts.map((a) => `${a.source} #${a.attempt}: ${a.ok ? "accepted" : `rejected (${a.reason})`}`).join("; ");
    out.push(`**Attempts:** ${tries}`);
    out.push("");
    out.push(fence(c.diff, "diff"));
    out.push("</details>");
  }
  out.push("");
  out.push(`---\nGenerated by ${productName} in ${(s.durationMs / 1000).toFixed(0)} s. Branch \`${s.branch}\`; one commit per finding.`);
  return out.join("\n");
}
