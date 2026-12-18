// Shared types. The EngineEvent union is the contract between the engine,
// the CLI renderer, the dashboard and the replay recorder: change it with care.

export type RuleId =
  | "hardcoded-secret"
  | "admin-route-no-auth"
  | "insecure-cors-headers"
  | "sql-injection";

export type Severity = "critical" | "high" | "medium";

export type FixSource = "grok" | "template";

export interface SourceFile {
  path: string; // repo-relative, forward slashes
  text: string;
  lines: string[];
}

export interface Finding {
  id: string; // `${ruleId}:${file}`
  ruleId: RuleId;
  title: string;
  severity: Severity;
  cwe: string; // e.g. "CWE-798"
  file: string; // repo-relative
  line: number; // 1-based primary line
  lines: number[]; // every affected line in the file
  snippet: string; // the primary line, secrets redacted
  why: string; // one sentence, plain language
  meta: Record<string, string>; // rule-specific details used by fixers and tests
}

export interface Rule {
  id: RuleId;
  title: string;
  severity: Severity;
  cwe: string;
  weight: number; // risk points while open
  residualWeight: number; // risk points left after the fix (e.g. a leaked key still needs rotating)
  residualNote?: string;
  testFile: string; // where the regression test for this rule lives
  detect(files: SourceFile[]): Finding[];
  allowedFiles(finding: Finding): string[]; // the only files a fix may create or change
}

export interface TestReport {
  ok: boolean; // exit code 0
  total: number;
  passed: number;
  failed: number;
  assertionFailure: boolean; // at least one failure is an ERR_ASSERTION (a real red, not a load error)
  lines: string[]; // compact human-readable summary, e.g. "✖ rejects requests without a token (401)"
  ms: number;
}

export interface CheckResult {
  ok: boolean;
  summary: string; // one line
  output: string; // tail of the raw output, at most ~40 lines
  ms: number;
}

export interface AttemptRecord {
  source: FixSource;
  attempt: number; // 1-based, per source
  ok: boolean;
  reason?: string; // why it was rejected
  ms: number;
}

export interface EvidenceCard {
  findingId: string;
  ruleId: RuleId;
  title: string;
  severity: Severity;
  cwe: string;
  file: string;
  line: number;
  lines: number[];
  snippet: string;
  why: string;
  source: FixSource; // who wrote the accepted fix
  attempts: AttemptRecord[];
  filesChanged: string[];
  diff: string; // unified diff of the accepted fix
  red: TestReport; // new test on the unpatched code: must fail with an assertion
  green: TestReport; // new test on the patched code: must pass
  suite: CheckResult; // the project's whole test suite on the patched code
  typecheck: CheckResult;
  rescan: CheckResult; // the rule no longer fires
  oracle?: TestReport; // patchproof's own core-property test, run on Grok-written patches only
  risk: { before: number; after: number }; // this finding's own points: weight -> residualWeight
  residualNote?: string;
  durationMs: number;
}

export interface RunSummary {
  ok: boolean;
  findings: number;
  fixed: number;
  failed: number;
  riskBefore: number;
  riskAfter: number;
  prUrl?: string;
  branch?: string;
  durationMs: number;
}

type Base = { runId: string; ts: number };

export type EngineEvent = Base &
  (
    | { type: "run.start"; repo: string; grok: boolean; pr: boolean; replay?: boolean }
    | { type: "preflight"; ok: boolean; repoName: string; owner?: string; base: string; branch: string; notes: string[] }
    | { type: "scan.done"; findings: Finding[]; riskBefore: number; filesScanned: number; ms: number }
    | { type: "fix.start"; findingId: string }
    | { type: "fix.attempt"; findingId: string; source: FixSource; attempt: number }
    | { type: "fix.reject"; findingId: string; source: FixSource; attempt: number; reason: string }
    | { type: "test.red"; findingId: string; report: TestReport }
    | { type: "test.green"; findingId: string; report: TestReport }
    | { type: "verify"; findingId: string; check: "suite" | "typecheck" | "rescan" | "oracle"; result: CheckResult }
    | { type: "card"; card: EvidenceCard }
    | { type: "fix.failed"; findingId: string; reason: string }
    | { type: "commit"; findingId: string; sha: string; message: string; riskAfter: number }
    | { type: "final"; suite: CheckResult; typecheck: CheckResult; remainingFindings: number; riskAfter: number }
    | { type: "pr.created"; url: string; number: number; branch: string }
    | { type: "pr.skipped"; reason: string }
    | { type: "log"; level: "info" | "warn" | "error"; message: string }
    | { type: "run.done"; summary: RunSummary }
    | { type: "run.error"; message: string }
  );

// Distributes over the union so each event keeps its own fields.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type EngineEventInput = DistributiveOmit<EngineEvent, "runId" | "ts">;
