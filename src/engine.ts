import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { killAllChildren } from "./exec.ts";
import {
  addWorktree,
  applyPatch,
  commit,
  currentBranch,
  gitOk,
  headSha,
  isDirty,
  removeWorktree,
  resetWorktree,
  stageAll,
  stagedDiff,
  stagedFiles,
  statusSnapshot,
} from "./git.ts";
import { createPr, githubInfo, postReview, prBody, prTitle, pushBranch, type GithubInfo } from "./github.ts";
import { runGrok } from "./grok.ts";
import { RULES, redactText, riskOf, ruleById, scan, secretLiterals } from "./rules.ts";
import { describeAttack, probe } from "./proof.ts";
import { applyPlanted, applyTemplate, oracleTest } from "./templates.ts";
import { buildTodo, type Failure } from "./todo.ts";
import { rescan, runSuite, runTestFile, runTypecheck } from "./verify.ts";
import type { Config } from "./config.ts";
import type {
  AttemptRecord,
  CheckResult,
  EngineEvent,
  EngineEventInput,
  EvidenceCard,
  Finding,
  ExploitProof,
  FixSource,
  ProbeResult,
  Rule,
  RuleId,
  RunSummary,
  TestReport,
} from "./types.ts";

export interface EngineRunOptions {
  grok: boolean;
  pr: boolean;
  only?: RuleId[];
  // Demo switch: first try one deliberately wrong, clearly labelled patch, to show a rejection.
  sabotage?: boolean;
}

class Rejected extends Error {}
class Aborted extends Error {}

interface Verified {
  diff: string; // raw: used only to apply the patch
  files: string[];
  red: TestReport;
  green: TestReport;
  suite: CheckResult;
  typecheck: CheckResult;
  rescan: CheckResult;
  oracle?: TestReport;
  proof?: ExploitProof;
}

interface FixOutcome {
  finding: Finding;
  attempts?: AttemptRecord[];
  card?: EvidenceCard; // display copy: secrets redacted
  rawDiff?: string;
  reason?: string;
}

// Lines that a fix for these four rules never needs, in the patch or in its test.
const FORBIDDEN_CODE = /\b(child_process|worker_threads|node:vm|GITHUB_TOKEN|GH_TOKEN|XAI_API_KEY)\b/;

function stamp(d = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`;
}

function lowerFirst(s: string): string {
  return /^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

function addedLines(diff: string): string[] {
  return diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
}

function removedLines(diff: string): string[] {
  return diff.split("\n").filter((l) => l.startsWith("-") && !l.startsWith("---"));
}

export class Engine extends EventEmitter {
  readonly runId: string;
  private readonly config: Config;
  private worktrees: string[] = [];
  private workRoot = "";
  private aborted = false;
  private sabotage = false;

  constructor(config: Config) {
    super();
    this.config = config;
    this.runId = stamp();
  }

  // A failing listener (dashboard, recorder) must never break the run or the event order.
  private send(e: EngineEventInput): void {
    const event = { ...e, runId: this.runId, ts: Date.now() } as EngineEvent;
    try {
      this.emit("event", event);
    } catch {
      // ignore listener errors
    }
  }

  // Ctrl+C: stop every child process and remove the worktrees.
  async abort(): Promise<void> {
    this.aborted = true;
    killAllChildren();
    await this.cleanup();
  }

  private async cleanup(): Promise<void> {
    const repo = this.config.target;
    for (const dir of this.worktrees.splice(0)) {
      try {
        await removeWorktree(repo, dir);
      } catch {
        // keep going: reset can prune leftovers
      }
    }
    if (this.workRoot) {
      try {
        rmSync(this.workRoot, { recursive: true, force: true });
      } catch {
        // ignore
      }
      this.workRoot = "";
    }
  }

  async run(opts: EngineRunOptions): Promise<RunSummary> {
    const started = Date.now();
    const repo = this.config.target;
    const summary: RunSummary = { ok: false, findings: 0, fixed: 0, failed: 0, riskBefore: 0, riskAfter: 0, durationMs: 0 };
    const useGrok = opts.grok && this.config.grok.enabled;
    this.sabotage = opts.sabotage === true;
    this.send({ type: "run.start", repo: basename(repo), grok: useGrok, pr: opts.pr });

    try {
      // ---- preflight: defensive-only guardrails ----
      const branch = `${this.config.branchPrefix}-${this.runId}`;
      const notes: string[] = [];
      const localBranch = await currentBranch(repo);
      let gh: GithubInfo | undefined;
      try {
        gh = await githubInfo(repo);
      } catch (err) {
        if (opts.pr) throw err;
        notes.push("No GitHub remote found: local-only run.");
      }
      if (gh) {
        if (gh.owner.toLowerCase() !== gh.viewer.toLowerCase()) {
          throw new Error(`Refusing to run: ${gh.nameWithOwner} belongs to ${gh.owner}, not to the signed-in user ${gh.viewer}.`);
        }
        if (branch === gh.defaultBranch) throw new Error("Refusing to use the default branch.");
        notes.push(`Owner check passed: ${gh.nameWithOwner} belongs to ${gh.viewer}.`);
      }
      let base: string;
      if (opts.pr && gh) {
        // Audit exactly what is on GitHub, whatever is checked out locally.
        await gitOk(repo, ["fetch", "-q", "origin", gh.defaultBranch]);
        base = await gitOk(repo, ["rev-parse", `origin/${gh.defaultBranch}`]);
        notes.push(`Auditing origin/${gh.defaultBranch} as it is on GitHub (local checkout: ${localBranch}).`);
        notes.push(`Fixes go to a new branch, ${branch}; ${gh.defaultBranch} is never pushed.`);
      } else {
        base = await headSha(repo);
        const dirty = await isDirty(repo);
        notes.push(`Auditing the last commit on ${localBranch}${dirty ? "; uncommitted changes are ignored" : ""}. PR disabled: fixes stay on a local branch.`);
      }
      notes.push(useGrok ? `Grok Build (${this.config.grok.model ?? "default model"}) writes each fix; template fallback if it fails.` : "Grok disabled: template fixes only.");
      this.send({ type: "preflight", ok: true, repoName: gh?.nameWithOwner ?? basename(repo), owner: gh?.owner, base: base.slice(0, 7), branch, notes });
      summary.branch = branch;

      // ---- scan the exact commit being fixed ----
      this.workRoot = mkdtempSync(join(tmpdir(), `patchproof-${this.runId}-`));
      const intDir = join(this.workRoot, "integration");
      await addWorktree(repo, intDir, base, branch);
      this.worktrees.push(intDir);
      const t0 = Date.now();
      const { findings, filesScanned } = await scan(intDir, opts.only);
      summary.findings = findings.length;
      summary.riskBefore = summary.riskAfter = riskOf(findings);
      this.send({ type: "scan.done", findings, riskBefore: summary.riskBefore, filesScanned, ms: Date.now() - t0 });
      if (!findings.length) {
        summary.ok = true;
        return summary;
      }

      // One fix per rule per run: the regression test path is per rule.
      const seen = new Set<RuleId>();
      const toFix: Finding[] = [];
      const failures = new Map<string, Failure>(); // why a finding is still open, for the to-do list
      for (const f of findings) {
        if (seen.has(f.ruleId)) {
          const reason = `Skipped: another ${f.ruleId} finding is being fixed in this run. Run again after merging.`;
          failures.set(f.id, { reason, attempts: [] });
          this.send({ type: "fix.failed", findingId: f.id, reason });
        } else {
          seen.add(f.ruleId);
          toFix.push(f);
        }
      }

      // ---- fix every finding in its own worktree, in parallel ----
      const repoStatus = await statusSnapshot(repo);
      const dirs = new Map<string, string>();
      for (const [i, f] of toFix.entries()) {
        const dir = join(this.workRoot, `${i}-${f.ruleId}`);
        await addWorktree(repo, dir, base);
        this.worktrees.push(dir);
        dirs.set(f.id, dir);
      }
      const settled = await Promise.allSettled(toFix.map((f) => this.fixOne(f, dirs.get(f.id)!, useGrok, repoStatus)));
      if (this.aborted) throw new Aborted("Run aborted.");
      const outcomes: FixOutcome[] = settled.map((s, i) =>
        s.status === "fulfilled" ? s.value : { finding: toFix[i], reason: s.reason instanceof Error ? s.reason.message : String(s.reason) },
      );

      // ---- integrate: one commit per verified fix on the fix branch ----
      const order = (id: RuleId) => RULES.findIndex((r) => r.id === id);
      const cards: EvidenceCard[] = [];
      let risk = summary.riskBefore;
      for (const o of outcomes.sort((a, b) => order(a.finding.ruleId) - order(b.finding.ruleId))) {
        if (!o.card || !o.rawDiff) {
          failures.set(o.finding.id, { reason: o.reason ?? "not fixed", attempts: o.attempts ?? [] });
          continue;
        }
        const applied = await applyPatch(intDir, o.rawDiff);
        if (applied.code !== 0) {
          const reason = `Patch did not apply on top of the other fixes: ${applied.stderr.trim()}`;
          failures.set(o.finding.id, { reason, attempts: [] });
          this.send({ type: "fix.failed", findingId: o.finding.id, reason });
          continue;
        }
        const rule = ruleById(o.finding.ruleId);
        risk = risk - rule.weight + rule.residualWeight;
        const sha = await commit(intDir, this.commitMessage(o.card, rule, risk));
        cards.push(o.card);
        this.send({ type: "commit", findingId: o.finding.id, sha, message: `fix(security): ${lowerFirst(o.card.title)}`, riskAfter: risk });
      }
      summary.fixed = cards.length;
      summary.failed = findings.length - cards.length;
      summary.riskAfter = risk;

      // ---- final verification of the combined branch ----
      const [suite, typecheck, after] = await Promise.all([
        runSuite(intDir, this.config),
        runTypecheck(intDir, this.config),
        scan(intDir, opts.only),
      ]);
      this.send({ type: "final", suite, typecheck, remainingFindings: after.findings.length, riskAfter: risk });

      // ---- what is left for a person to do ----
      const todo = await buildTodo({ repo, base, findings, cards, failures, visibility: gh?.visibility }).catch(() => []);
      if (todo.length) this.send({ type: "todo", items: todo, riskLeft: risk });

      // ---- pull request ----
      if (!opts.pr) {
        this.send({ type: "pr.skipped", reason: `PR disabled. Fixes are committed on local branch ${branch}.` });
      } else if (!cards.length) {
        this.send({ type: "pr.skipped", reason: "No verified fixes to propose." });
      } else if (!suite.ok || !typecheck.ok) {
        this.send({ type: "pr.skipped", reason: "The combined branch did not pass the final checks, so no PR was opened." });
      } else if (gh) {
        await pushBranch(intDir, gh, branch);
        const finalChecks = [
          suite.summary,
          typecheck.summary,
          `Rescan: ${after.findings.length} finding${after.findings.length === 1 ? "" : "s"} remaining`,
        ];
        const body = prBody(cards, { ...summary, durationMs: Date.now() - started }, finalChecks, this.config.productName, todo);
        const pr = await createPr(intDir, gh, branch, prTitle(cards), body);
        summary.prUrl = pr.url;
        this.send({ type: "pr.created", url: pr.url, number: pr.number, branch });
        // Line comments are a nicety: the PR stands without them.
        try {
          const n = await postReview(intDir, gh, pr.number, cards, this.config.productName);
          if (n) this.send({ type: "log", level: "info", message: `Posted ${n} review comment${n === 1 ? "" : "s"} on the changed lines of PR #${pr.number}.` });
        } catch (err) {
          this.send({ type: "log", level: "warn", message: redactText(err instanceof Error ? err.message : String(err)) });
        }
      }
      summary.ok = summary.failed === 0 && suite.ok && typecheck.ok;
      return summary;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.send({ type: "run.error", message: redactText(message) });
      return summary;
    } finally {
      await this.cleanup();
      summary.durationMs = Date.now() - started;
      this.send({ type: "run.done", summary });
    }
  }

  private commitMessage(card: EvidenceCard, rule: Rule, riskAfter: number): string {
    return [
      `fix(security): ${lowerFirst(card.title)} in ${card.file}`,
      "",
      card.why,
      "",
      `Rule: ${rule.id} (${rule.cwe}) at ${card.file}:${card.lines.join(",")}`,
      `Fix written by: ${card.source === "grok" ? `Grok Build (${this.config.grok.model ?? "default model"})` : "template fallback"}`,
      `Proof: ${rule.testFile} failed on the original code (${card.red.failed} failing) and passes with this patch (${card.green.passed}/${card.green.total}).`,
      `Also passing: ${card.suite.summary}; ${card.typecheck.summary}; ${card.rescan.summary}${card.oracle ? `; patchproof's own test ${card.oracle.passed}/${card.oracle.total}` : ""}.`,
      ...(card.residualNote ? [`Action needed: ${card.residualNote}`] : []),
      `Risk score after this commit: ${riskAfter}`,
      "",
      `patchproof-run: ${this.runId}`,
    ].join("\n");
  }

  // Tries Grok (with retries), then the template, until a candidate passes every check.
  private async fixOne(f: Finding, dir: string, useGrok: boolean, repoStatus: string): Promise<FixOutcome> {
    const rule = ruleById(f.ruleId);
    const started = Date.now();
    this.send({ type: "fix.start", findingId: f.id });
    const plan: { source: FixSource; attempt: number }[] = [];
    if (this.sabotage && f.ruleId === "sql-injection") plan.push({ source: "planted", attempt: 1 });
    if (useGrok) for (let i = 1; i <= 1 + this.config.grok.retries; i++) plan.push({ source: "grok", attempt: i });
    plan.push({ source: "template", attempt: 1 });

    const attempts: AttemptRecord[] = [];
    let feedback = "";
    for (const { source, attempt } of plan) {
      if (this.aborted) return { finding: f, reason: "aborted" };
      const t = Date.now();
      this.send({ type: "fix.attempt", findingId: f.id, source, attempt });
      try {
        await resetWorktree(dir);
        if (source === "grok") {
          const g = await runGrok(dir, f, rule, this.config, feedback);
          if (!g.ok) throw new Rejected(g.reason ?? "Grok failed");
          if ((await statusSnapshot(this.config.target)) !== repoStatus) {
            throw new Rejected("the real repository changed while Grok was running; work outside the worktree is not allowed");
          }
        } else if (source === "planted") {
          applyPlanted(dir, f, this.config);
        } else {
          applyTemplate(dir, f, this.config);
        }
        const v = await this.verify(dir, f, rule, source);
        // Defence in depth: a planted patch must never reach a commit, whatever the checks say.
        if (source === "planted") throw new Rejected("planted patches are never accepted");
        attempts.push({ source, attempt, ok: true, ms: Date.now() - t });
        const card: EvidenceCard = {
          findingId: f.id,
          ruleId: f.ruleId,
          title: f.title,
          severity: f.severity,
          cwe: f.cwe,
          file: f.file,
          line: f.line,
          lines: f.lines,
          snippet: f.snippet,
          why: f.why,
          source,
          attempts,
          filesChanged: v.files,
          diff: redactText(v.diff),
          red: v.red,
          green: v.green,
          suite: v.suite,
          typecheck: v.typecheck,
          rescan: v.rescan,
          oracle: v.oracle,
          proof: v.proof,
          risk: { before: rule.weight, after: rule.residualWeight },
          residualNote: rule.residualNote,
          durationMs: Date.now() - started,
        };
        this.send({ type: "card", card });
        return { finding: f, card, rawDiff: v.diff };
      } catch (err) {
        const reason = redactText(err instanceof Error ? err.message : String(err));
        attempts.push({ source, attempt, ok: false, reason, ms: Date.now() - t });
        this.send({ type: "fix.reject", findingId: f.id, source, attempt, reason });
        // A planted patch is not Grok's work, so its rejection is not feedback for Grok.
        if (source !== "planted") feedback = reason;
      }
    }
    const reason = `No candidate passed verification (${attempts.length} attempt${attempts.length === 1 ? "" : "s"}).`;
    this.send({ type: "fix.failed", findingId: f.id, reason });
    return { finding: f, reason, attempts };
  }

  // The proof: allowlist and content checks, red on the original code, then green + suite +
  // typecheck + rescan, and for Grok patches patchproof's own core-property test.
  private async verify(dir: string, f: Finding, rule: Rule, source: FixSource): Promise<Verified> {
    await stageAll(dir);
    const files = await stagedFiles(dir);
    if (!files.length) throw new Rejected("no files were changed");
    const allowed = rule.allowedFiles(f);
    const outside = files.filter((x) => !allowed.includes(x));
    if (outside.length) throw new Rejected(`changed files outside the allowlist: ${outside.join(", ")}`);
    if (!files.includes(rule.testFile)) throw new Rejected(`no regression test was written at ${rule.testFile}`);
    if (files.length === 1) throw new Rejected("only a test was written, no fix");
    const diff = await stagedDiff(dir);

    // The patch must not re-add the secret it removes (in .env.example, a test, anywhere).
    const added = addedLines(diff);
    const removedSecrets = secretLiterals(removedLines(diff).join("\n"));
    if (added.some((l) => removedSecrets.some((s) => l.includes(s)) || secretLiterals(l).length > 0)) {
      throw new Rejected("the patch writes a secret value into a file");
    }
    const forbidden = added.find((l) => FORBIDDEN_CODE.test(l));
    if (forbidden) throw new Rejected(`the patch or test uses something a fix never needs: ${forbidden.match(FORBIDDEN_CODE)?.[1]}`);
    const testSource = readFileSync(join(dir, rule.testFile), "utf8");

    // Red: the new test alone, against the original code.
    await resetWorktree(dir);
    mkdirSync(dirname(join(dir, rule.testFile)), { recursive: true });
    writeFileSync(join(dir, rule.testFile), testSource);
    const attack = describeAttack(f, this.config);
    // Evidence only: a probe that cannot run never fails a fix.
    const tryProbe = (phase: "before" | "after") =>
      probe(dir, f, this.config).then(
        (result): ProbeResult | undefined => {
          this.send({ type: "proof", findingId: f.id, phase, attack: attack.attack, request: attack.request, command: attack.command, result });
          return result;
        },
        () => undefined,
      );
    const [red, before] = await Promise.all([runTestFile(dir, rule.testFile, this.config), tryProbe("before")]);
    this.send({ type: "test.red", findingId: f.id, report: red });
    if (red.ok) throw new Rejected("the new test passes on the original code, so it proves nothing");
    if (!red.assertionFailure) throw new Rejected(`the new test could not run (no assertion failure): ${red.lines[0] ?? ""}`);

    // Green: the full patch.
    await resetWorktree(dir);
    const applied = await applyPatch(dir, diff);
    if (applied.code !== 0) throw new Rejected(`the patch did not apply cleanly: ${applied.stderr.trim()}`);
    const green = await runTestFile(dir, rule.testFile, this.config);
    this.send({ type: "test.green", findingId: f.id, report: green });
    if (!green.ok) throw new Rejected(`the new test still fails with the patch: ${green.lines.find((l) => l.startsWith("✖")) ?? ""}`);

    const [suite, typecheck, rs, after] = await Promise.all([
      runSuite(dir, this.config),
      runTypecheck(dir, this.config),
      rescan(dir, f),
      tryProbe("after"),
    ]);
    const proof = before && after ? { ...attack, before, after } : undefined;
    this.send({ type: "verify", findingId: f.id, check: "suite", result: suite });
    this.send({ type: "verify", findingId: f.id, check: "typecheck", result: typecheck });
    this.send({ type: "verify", findingId: f.id, check: "rescan", result: rs });
    if (!suite.ok) throw new Rejected(`the existing test suite broke: ${suite.output.split("\n").find((l) => /✖|not ok/.test(l)) ?? suite.summary}`);
    if (!typecheck.ok) throw new Rejected(`typecheck failed: ${typecheck.output.split("\n").find((l) => /error TS/.test(l)) ?? typecheck.summary}`);
    if (!rs.ok) throw new Rejected(rs.summary);

    // Independent oracle: Grok wrote both the fix and its test, so it must also pass ours.
    let oracle: TestReport | undefined;
    if (source === "grok") {
      const oracleFile = `.patchproof-oracle/${rule.id}.test.ts`;
      mkdirSync(dirname(join(dir, oracleFile)), { recursive: true });
      writeFileSync(join(dir, oracleFile), oracleTest(f, this.config, oracleFile));
      oracle = await runTestFile(dir, oracleFile, this.config);
      rmSync(join(dir, ".patchproof-oracle"), { recursive: true, force: true });
      this.send({
        type: "verify",
        findingId: f.id,
        check: "oracle",
        result: {
          ok: oracle.ok,
          summary: oracle.ok ? `patchproof's own test passed (${oracle.passed}/${oracle.total})` : `patchproof's own test failed`,
          output: oracle.lines.join("\n"),
          ms: oracle.ms,
        },
      });
      if (!oracle.ok) throw new Rejected(`patchproof's own test failed on this patch: ${oracle.lines.find((l) => l.startsWith("✖")) ?? ""}`);
    }
    return { diff, files, red, green, suite, typecheck, rescan: rs, oracle, proof };
  }
}
