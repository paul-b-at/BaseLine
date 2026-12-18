#!/usr/bin/env node
import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadConfig, type Config } from "./config.ts";
import { Engine } from "./engine.ts";
import { run } from "./exec.ts";
import { githubInfo } from "./github.ts";
import { riskOf, scan } from "./rules.ts";
import type { EngineEvent, Finding } from "./types.ts";

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: number) => (s: string) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = c(31), green = c(32), yellow = c(33), cyan = c(36), dim = c(2), bold = c(1);

const SEV: Record<string, string> = { critical: red("CRIT"), high: yellow("HIGH"), medium: yellow("MED ") };

function printFinding(f: Finding): void {
  console.log(`  ${SEV[f.severity]}  ${f.ruleId.padEnd(22)} ${cyan(`${f.file}:${f.line}`.padEnd(26))} ${dim(f.snippet.slice(0, 80))}`);
}

const short = (id: string) => `[${id.split(":")[0]}]`;

export function render(e: EngineEvent): void {
  switch (e.type) {
    case "run.start":
      console.log(bold(`\n▶ ${e.replay ? "REPLAY of a recorded run: " : ""}auditing ${e.repo}`) + dim(`  (Grok ${e.grok ? "on" : "off"}, PR ${e.pr ? "on" : "off"})`));
      break;
    case "preflight":
      console.log(`${green("✔ preflight")} ${e.repoName} @ ${e.base}`);
      for (const n of e.notes) console.log(dim(`    ${n}`));
      break;
    case "scan.done":
      console.log(`${bold("● scan")} ${e.findings.length} findings in ${e.filesScanned} files · risk ${bold(String(e.riskBefore))} ${dim(`(${e.ms} ms)`)}`);
      e.findings.forEach(printFinding);
      break;
    case "fix.attempt":
      console.log(dim(`  → ${short(e.findingId)} ${e.source === "grok" ? "Grok Build" : "template"} attempt ${e.attempt}`));
      break;
    case "fix.reject":
      console.log(yellow(`  ✖ ${short(e.findingId)} ${e.source} #${e.attempt} rejected: ${e.reason}`));
      break;
    case "test.red":
      console.log(`  ${red("● red  ")} ${short(e.findingId)} new test on the original code: ${e.report.failed} failing${e.report.assertionFailure ? "" : yellow(" (not an assertion)")}`);
      for (const l of e.report.lines.filter((x) => x.startsWith("✖")).slice(0, 2)) console.log(red(`      ${l}`));
      break;
    case "test.green":
      console.log(`  ${e.report.ok ? green("● green") : red("● still red")} ${short(e.findingId)} with the patch: ${e.report.passed}/${e.report.total} passing`);
      break;
    case "verify":
      if (e.check === "oracle") {
        console.log(`  ${e.result.ok ? green("● oracle") : red("● oracle")} ${short(e.findingId)} ${e.result.summary}`);
      }
      break;
    case "card":
      console.log(
        `${green("✔ verified")} ${short(e.card.findingId)} ${e.card.title}: suite ✓ typecheck ✓ rescan ✓ ` +
          dim(`(${e.card.source === "grok" ? "Grok Build" : "template fallback"}, ${(e.card.durationMs / 1000).toFixed(1)} s, files: ${e.card.filesChanged.join(", ")})`),
      );
      if (e.card.residualNote) console.log(yellow(`    ⚠ ${e.card.residualNote}`));
      break;
    case "fix.failed":
      console.log(red(`✖ ${short(e.findingId)} not fixed: ${e.reason}`));
      break;
    case "commit":
      console.log(`${cyan("⎇ commit")} ${e.sha} ${e.message} ${dim(`· risk now ${e.riskAfter}`)}`);
      break;
    case "final":
      console.log(
        `${bold("● final")} ${e.suite.ok ? green(e.suite.summary) : red(e.suite.summary)} · ${e.typecheck.ok ? green(e.typecheck.summary) : red(e.typecheck.summary)} · ${e.remainingFindings} findings remain · risk ${bold(String(e.riskAfter))}`,
      );
      break;
    case "pr.created":
      console.log(`${green(bold("✔ PR opened"))} ${bold(e.url)}`);
      break;
    case "pr.skipped":
      console.log(dim(`  PR: ${e.reason}`));
      break;
    case "log":
      console.log(e.level === "error" ? red(e.message) : e.level === "warn" ? yellow(e.message) : dim(e.message));
      break;
    case "run.error":
      console.log(red(bold(`✖ ${e.message}`)));
      break;
    case "run.done": {
      const s = e.summary;
      console.log(bold(`\n■ done in ${(s.durationMs / 1000).toFixed(1)} s: ${s.fixed}/${s.findings} fixed, risk ${s.riskBefore} → ${s.riskAfter}`) + (s.prUrl ? `\n  ${s.prUrl}` : ""));
      break;
    }
    default:
      break;
  }
}

function parseArgs(argv: string[]): { cmd: string; positional: string[]; flags: Record<string, string | boolean> } {
  const [cmd = "help", ...rest] = argv;
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = rest[i + 1];
      if ((key === "record" || key === "speed") && next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else flags[key] = true;
    } else positional.push(a);
  }
  return { cmd, positional, flags };
}

async function cmdScan(config: Config): Promise<number> {
  const { findings, filesScanned } = await scan(config.target);
  console.log(bold(`● ${findings.length} findings in ${filesScanned} files of ${config.target} · risk ${riskOf(findings)}`));
  findings.forEach(printFinding);
  for (const f of findings) console.log(dim(`    ${f.ruleId}: ${f.why}`));
  return findings.length ? 1 : 0;
}

async function cmdFix(config: Config, flags: Record<string, string | boolean>): Promise<number> {
  const engine = new Engine(config);
  engine.on("event", render);
  // Ctrl+C: stop Grok and the test runners (they run in their own process groups) and remove worktrees.
  let stopping = false;
  const stop = () => {
    if (stopping) process.exit(130);
    stopping = true;
    console.log(yellow("\nStopping: killing child processes and removing worktrees…"));
    engine.abort().finally(() => process.exit(130));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  if (typeof flags.record === "string") {
    const { createRecorder } = await import("./recorder.ts");
    const rec = createRecorder(resolve(process.cwd(), flags.record));
    engine.on("event", (e: EngineEvent) => rec.write(e));
    const summary = await engine.run({ grok: !flags["no-grok"], pr: !flags["no-pr"] });
    await rec.close();
    return summary.ok ? 0 : 1;
  }
  const summary = await engine.run({ grok: !flags["no-grok"], pr: !flags["no-pr"] });
  return summary.ok ? 0 : 1;
}

async function cmdReplay(config: Config, file: string | undefined, flags: Record<string, string | boolean>): Promise<number> {
  const { replayFile, latestRecording } = await import("./replay.ts");
  const path = file ? resolve(process.cwd(), file) : latestRecording(config.projectRoot);
  await replayFile(path, { speed: Number(flags.speed ?? 1) }, render);
  return 0;
}

async function cmdServe(config: Config): Promise<number> {
  const { startDashboard } = await import("./dashboard.ts");
  const d = await startDashboard(config);
  console.log(bold(`Dashboard: ${d.url}`) + dim("  (localhost only, Ctrl+C to stop)"));
  await new Promise(() => undefined);
  return 0;
}

// Restores the demo: closes patchproof PRs, deletes fix branches, prunes worktrees. main is never touched.
async function cmdReset(config: Config): Promise<number> {
  const repo = config.target;
  let problems = 0;

  // 1. Local, no network: leftover worktrees from aborted runs, then fix branches.
  const wt = (await run("git", ["worktree", "list", "--porcelain"], { cwd: repo })).stdout;
  const stale = wt
    .split("\n")
    .filter((l) => l.startsWith("worktree ") && /patchproof-|pp-grokprobe|pp-speed/.test(l))
    .map((l) => l.slice("worktree ".length));
  for (const dir of stale) {
    const r = await run("git", ["worktree", "remove", "--force", "--force", dir], { cwd: repo });
    if (r.code !== 0) rmSync(dir, { recursive: true, force: true });
  }
  await run("git", ["worktree", "prune"], { cwd: repo });
  for (const name of readdirSync(tmpdir())) {
    if (name.startsWith("patchproof-")) rmSync(join(tmpdir(), name), { recursive: true, force: true });
  }
  const branches = (await run("git", ["branch", "--list", `${config.branchPrefix}-*`, "--format=%(refname:short)"], { cwd: repo })).stdout.split("\n").filter(Boolean);
  let deleted = 0;
  for (const b of branches) {
    const r = await run("git", ["branch", "-D", b], { cwd: repo });
    if (r.code === 0) deleted++;
    else {
      problems++;
      console.log(red(`could not delete local branch ${b}: ${r.stderr.trim()}`));
    }
  }
  console.log(dim(`removed ${stale.length} stale worktree(s), deleted ${deleted}/${branches.length} local fix branch(es)`));

  // 2. GitHub: close open patchproof PRs, delete every remote fix branch.
  let gh;
  try {
    gh = await githubInfo(repo);
  } catch (err) {
    console.log(yellow(`GitHub cleanup skipped: ${err instanceof Error ? err.message : String(err)}`));
    return problems ? 1 : 0;
  }
  if (gh.owner.toLowerCase() !== gh.viewer.toLowerCase()) throw new Error(`Refusing: ${gh.nameWithOwner} is not owned by ${gh.viewer}.`);
  const list = await run("gh", ["pr", "list", "--repo", gh.nameWithOwner, "--state", "open", "--json", "number,headRefName", "--limit", "100"], { cwd: repo, timeoutMs: 30_000 });
  const prs = (JSON.parse(list.stdout || "[]") as { number: number; headRefName: string }[]).filter((p) => p.headRefName.startsWith(config.branchPrefix));
  for (const p of prs) {
    const r = await run("gh", ["pr", "close", String(p.number), "--repo", gh.nameWithOwner], { cwd: repo, timeoutMs: 60_000 });
    if (r.code === 0) console.log(green(`closed PR #${p.number} (${p.headRefName})`));
    else {
      problems++;
      console.log(red(`could not close PR #${p.number}: ${r.stderr.trim()}`));
    }
  }
  const url = `https://github.com/${gh.nameWithOwner}.git`;
  const remote = (await run("git", ["ls-remote", "--heads", url, `${config.branchPrefix}-*`], { cwd: repo, timeoutMs: 30_000 })).stdout
    .split("\n")
    .map((l) => l.split("\t")[1]?.replace("refs/heads/", ""))
    .filter((b): b is string => Boolean(b));
  if (remote.length) {
    const r = await run("git", ["push", "-q", url, "--delete", ...remote], { cwd: repo, timeoutMs: 60_000 });
    if (r.code !== 0) {
      problems++;
      console.log(red(`could not delete remote branches: ${r.stderr.trim()}`));
    }
  }
  console.log(
    (problems ? yellow : green)(
      `reset done: ${prs.length} PR(s) closed, ${remote.length} remote and ${deleted} local fix branch(es) deleted; ${gh.defaultBranch} untouched`,
    ),
  );
  return problems ? 1 : 0;
}

const HELP = `patchproof: find security flaws, patch them, prove each fix with tests, open a PR

  node src/cli.ts scan [repo]                                   findings and risk score, no changes
  node src/cli.ts fix [repo] [--no-grok] [--no-pr] [--record <file>]
  node src/cli.ts replay [file] [--speed N]                     replay a recorded run
  node src/cli.ts serve                                         dashboard on http://127.0.0.1:4317
  node src/cli.ts reset [repo]                                  close patchproof PRs, delete fix branches

repo defaults to "target" in patchproof.config.json.`;

async function main(): Promise<number> {
  const { cmd, positional, flags } = parseArgs(process.argv.slice(2));
  const target = cmd === "replay" ? undefined : positional[0];
  const config = loadConfig({ target });
  switch (cmd) {
    case "scan":
      return cmdScan(config);
    case "fix":
      return cmdFix(config, flags);
    case "replay":
      return cmdReplay(config, positional[0], flags);
    case "serve":
      return cmdServe(config);
    case "reset":
      return cmdReset(config);
    default:
      console.log(HELP);
      return cmd === "help" || cmd === "--help" ? 0 : 2;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(red(err instanceof Error ? err.message : String(err)));
    process.exit(1);
  },
);
