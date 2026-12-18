// Dashboard state, built from the engine's event stream. A straight port of the old
// public/app.js logic: one mutable run object, changed per event; React re-renders after.
import type {
  CheckResult,
  EngineEvent,
  EvidenceCard,
  ExploitProof,
  Finding,
  FixSource,
  ProbeResult,
  RunSummary,
  TestReport,
  TodoItem,
} from "../../../../src/types.ts"

export type StepKey = "found" | "red" | "patched" | "green" | "checks" | "committed"
export type CheckKey = "suite" | "typecheck" | "rescan" | "oracle"
export type StepState = "pending" | "active" | "done" | "fail"
export type CheckState = "pending" | "done" | "fail"
export type CardPhase = "working" | "proven" | "committed" | "failed" | "rejected" | null

export const STEPS: [StepKey, string][] = [
  ["found", "Found"],
  ["red", "Red test"],
  ["patched", "Patched"],
  ["green", "Green"],
  ["checks", "Checks"],
  ["committed", "Committed"],
]
export const CHECKS: [CheckKey, string][] = [
  ["suite", "Suite"],
  ["typecheck", "Typecheck"],
  ["rescan", "Rescan"],
  ["oracle", "Own test"], // only for Grok-written fixes: patchproof's independent test
]
const OPTIONAL_CHECKS = new Set<CheckKey>(["oracle"])
export const SEVERITY_LABEL: Record<string, string> = { critical: "Critical", high: "High", medium: "Medium" }
const RULE_WEIGHT: Record<string, number> = { "hardcoded-secret": 9, "admin-route-no-auth": 8, "insecure-cors-headers": 4, "sql-injection": 9 }
const SEVERITY_WEIGHT: Record<string, number> = { critical: 9, high: 8, medium: 4 }
export const SHORT_NAME: Record<string, string> = {
  "sql-injection": "SQL injection",
  "admin-route-no-auth": "Admin auth",
  "insecure-cors-headers": "CORS",
  "hardcoded-secret": "Leaked key",
}
export const SOURCE_LABEL: Record<FixSource, string> = { grok: "Grok Build", template: "Template fallback", planted: "Planted bad patch (demo)" }
export const GOAL_SECONDS = 90

export interface Attempt {
  source: FixSource
  attempt: number
  state: "running" | "rejected" | "accepted" | "stopped"
  reason?: string
  ms?: number
}

export interface Card {
  finding: Finding
  weight: number
  residual: number | null
  residualNote: string | null
  history: Attempt[]
  attempt: { source: FixSource; attempt: number; startTs: number; phase: "writing" | "verifying" } | null
  checks: Partial<Record<CheckKey, { ok: boolean }>>
  checkState: Record<CheckKey, CheckState>
  checkTitle: Partial<Record<CheckKey, string>>
  steps: Record<StepKey, StepState>
  cardData: EvidenceCard | null
  committed: boolean
  failed: boolean
  phase: CardPhase
  badge: FixSource | null
  status: string
  commit: { sha: string; message: string } | null
  red: TestReport | null
  green: TestReport | null
  proof: (Partial<Omit<ExploitProof, "before" | "after">> & { before?: ProbeResult; after?: ProbeResult }) | null
}

export interface FinalChecks {
  suite: CheckResult
  typecheck: CheckResult
  remainingFindings: number
  riskAfter: number
}

export interface Run {
  startTs: number | null
  endTs: number | null
  replay: boolean
  order: string[]
  cards: Record<string, Card>
  riskBefore: number | null
  riskNow: number | null
  weightsExact: boolean
  final: FinalChecks | null
  pr: { url: string; number: number; branch: string } | null
  prSkipped: string | null
  summary: RunSummary | null
  error: string | null
  status: string
  branch: string
  todo: { items: TodoItem[]; riskLeft: number } | null
  started: boolean
  speed: number // replay speed: clocks on the page run this much faster than real time
}

export function newRun(running = false): Run {
  return {
    startTs: null,
    endTs: null,
    replay: false,
    order: [],
    cards: {},
    riskBefore: null,
    riskNow: null,
    weightsExact: false,
    final: null,
    pr: null,
    prSkipped: null,
    summary: null,
    error: null,
    status: running ? "Starting…" : "Ready.",
    branch: "",
    todo: null,
    started: false,
    speed: 1,
  }
}

export const allCards = (run: Run): Card[] => run.order.map((id) => run.cards[id]).filter(Boolean)

function estimateWeight(f: Finding): number {
  const fromMeta = Number(f.meta && f.meta.weight)
  if (Number.isFinite(fromMeta) && fromMeta > 0) return fromMeta
  return RULE_WEIGHT[f.ruleId] ?? SEVERITY_WEIGHT[f.severity] ?? 5
}

function newCard(f: Finding): Card {
  const steps = Object.fromEntries(STEPS.map(([k]) => [k, "pending"])) as Record<StepKey, StepState>
  steps.found = "done"
  return {
    finding: f,
    weight: estimateWeight(f),
    residual: null,
    residualNote: null,
    history: [],
    attempt: null,
    checks: {},
    checkState: { suite: "pending", typecheck: "pending", rescan: "pending", oracle: "pending" },
    checkTitle: {},
    steps,
    cardData: null,
    committed: false,
    failed: false,
    phase: null,
    badge: null,
    status: "Waiting to start",
    commit: null,
    red: null,
    green: null,
    proof: null,
  }
}

export const isOptionalCheck = (k: CheckKey) => OPTIONAL_CHECKS.has(k)

function setCheck(c: Card, key: CheckKey, state: CheckState, title?: string) {
  c.checkState[key] = state
  if (title) c.checkTitle[key] = title
}

function resetPipeline(c: Card) {
  for (const [k] of STEPS) c.steps[k] = "pending"
  for (const [k] of CHECKS) setCheck(c, k, "pending")
  c.checkTitle = {}
  c.steps.found = "done"
  c.steps.red = "active"
  c.red = null
  c.green = null
  c.proof = null
  c.checks = {}
}

function activeStepToFail(c: Card) {
  for (const [k] of STEPS) {
    if (c.steps[k] === "active") {
      c.steps[k] = "fail"
      return
    }
  }
}

function finishChecksStep(c: Card) {
  const results = CHECKS.filter(([k]) => !OPTIONAL_CHECKS.has(k) || c.checks[k]).map(([k]) => c.checks[k])
  if (results.some((r) => r && !r.ok)) c.steps.checks = "fail"
  else if (results.every((r) => r && r.ok)) c.steps.checks = "done"
  else c.steps.checks = "active"
}

export function workingText(c: Card, now: number, speed = 1): string {
  if (!c.attempt) return c.status
  const secs = Math.max(0, Math.floor(((now - c.attempt.startTs) * speed) / 1000))
  const what =
    c.attempt.source === "grok"
      ? "Grok Build is writing a test and a patch"
      : c.attempt.source === "planted"
        ? "Trying a deliberately wrong patch, planted for this demo"
        : "Template fallback is writing the fix"
  return c.attempt.phase === "writing" ? `${what}… ${secs} s` : c.status
}

function progressStatus(run: Run): string {
  const all = allCards(run)
  const proven = all.filter((c) => c.cardData).length
  const failed = all.filter((c) => c.failed).length
  let s = `${proven} of ${all.length} fixes proven`
  if (failed) s += `, ${failed} not fixed`
  return s
}

export function riskLabel(run: Run): string {
  const notes = allCards(run)
    .filter((c) => c.committed && (c.residual ?? 0) > 0 && c.residualNote)
    .map((c) => c.residualNote)
  if (run.riskBefore === null) return "risk points"
  if (notes.length) return `risk points left. ${notes.join(" ")}`
  return run.riskNow === 0 ? "risk points left" : "risk points"
}

export function riskTone(run: Run): "idle" | "settled" | "dropping" | "hot" {
  if (run.riskNow === null) return "idle"
  const all = allCards(run)
  const settled = all.length > 0 && all.every((c) => c.committed || c.failed)
  if (settled) return "settled"
  return run.riskBefore !== null && run.riskNow < run.riskBefore ? "dropping" : "hot"
}

// Applies one engine event to the run. Returns true if the run turned out to be a replay
// (the caller then refreshes the recording path).
export function applyEvent(run: Run, e: EngineEvent): void {
  const card = (id: string) => run.cards[id]
  switch (e.type) {
    case "run.start": {
      run.startTs = e.ts
      run.replay = !!e.replay
      run.speed = e.replay && typeof e.speed === "number" && e.speed > 0 ? e.speed : 1
      run.started = true
      const opts = run.replay ? "Replaying a recorded run" : `Live run, Grok ${e.grok ? "on" : "off"}, pull request ${e.pr ? "on" : "off"}`
      run.status = `${opts}. Checking the repository…`
      break
    }
    case "preflight": {
      run.branch = e.branch ? ` on branch ${e.branch} from ${e.base}` : ""
      if (e.ok) run.status = `Preflight passed. ${(e.notes || []).slice(0, 2).join(". ")}. Scanning…`
      else {
        run.status = "Preflight failed."
        run.error = ["Preflight failed:", ...(e.notes || [])].join("\n")
      }
      break
    }
    case "scan.done": {
      run.started = true
      run.riskBefore = e.riskBefore
      run.riskNow = e.riskBefore
      run.order = []
      run.cards = {}
      let sum = 0
      for (const f of e.findings) {
        const c = newCard(f)
        sum += c.weight
        run.cards[f.id] = c
        run.order.push(f.id)
      }
      run.weightsExact = sum === e.riskBefore
      const n = e.findings.length
      run.status =
        n === 0
          ? `No findings in ${e.filesScanned} files. Nothing to fix.`
          : `Found ${n} ${n === 1 ? "flaw" : "flaws"} in ${e.filesScanned} files (${e.ms} ms). Fixing them in parallel…`
      break
    }
    case "fix.start": {
      const c = card(e.findingId)
      if (!c) break
      c.steps.red = "active"
      c.status = "Starting…"
      c.phase = "working"
      break
    }
    case "fix.attempt": {
      const c = card(e.findingId)
      if (!c) break
      for (const a of c.history) if (a.state === "running") a.state = "stopped"
      c.attempt = { source: e.source, attempt: e.attempt, startTs: e.ts, phase: "writing" }
      c.history.push({ source: e.source, attempt: e.attempt, state: "running" })
      resetPipeline(c)
      c.badge = e.source
      c.phase = "working"
      break
    }
    case "fix.reject": {
      const c = card(e.findingId)
      if (!c) break
      const a = [...c.history].reverse().find((x) => x.source === e.source && x.attempt === e.attempt)
      if (a) Object.assign(a, { state: "rejected", reason: e.reason })
      else c.history.push({ source: e.source, attempt: e.attempt, state: "rejected", reason: e.reason })
      c.attempt = null
      activeStepToFail(c)
      c.phase = "rejected"
      c.status = `${SOURCE_LABEL[e.source] || e.source} attempt rejected: ${e.reason}`
      break
    }
    case "test.red": {
      const c = card(e.findingId)
      if (!c) break
      if (c.attempt) c.attempt.phase = "verifying"
      const proves = !e.report.ok
      c.steps.red = proves ? "done" : "fail"
      if (proves) c.steps.patched = "active"
      c.red = e.report
      c.status = proves
        ? "The new test fails on the current code, as it should. Applying the patch…"
        : "The new test passes on the unpatched code, so it proves nothing."
      break
    }
    case "proof": {
      const c = card(e.findingId)
      if (!c) break
      c.proof = c.proof || {}
      c.proof.attack = e.attack
      c.proof.request = e.request
      c.proof.command = e.command
      c.proof[e.phase] = e.result
      break
    }
    case "test.green": {
      const c = card(e.findingId)
      if (!c) break
      if (c.attempt) c.attempt.phase = "verifying"
      c.steps.patched = "done"
      c.steps.green = e.report.ok ? "done" : "fail"
      if (e.report.ok) c.steps.checks = "active"
      c.green = e.report
      c.status = e.report.ok
        ? "The same test passes with the patch. Running the whole suite, the type check and a rescan…"
        : "The test still fails with the patch."
      break
    }
    case "verify": {
      const c = card(e.findingId)
      if (!c) break
      c.checks[e.check] = e.result
      setCheck(c, e.check, e.result.ok ? "done" : "fail", e.result.summary)
      finishChecksStep(c)
      c.status = e.result.summary
      break
    }
    case "card": {
      const d = e.card
      const c = card(d.findingId)
      if (!c) break
      c.cardData = d
      c.attempt = null
      c.weight = d.risk.before
      c.residual = d.risk.after
      c.residualNote = d.residualNote || null
      c.history = (d.attempts || []).map((a) => ({ source: a.source, attempt: a.attempt, state: a.ok ? "accepted" : "rejected", reason: a.reason, ms: a.ms }))
      c.badge = d.source
      c.steps.found = "done"
      c.steps.red = d.red.ok ? "fail" : "done"
      c.steps.patched = "done"
      c.steps.green = d.green.ok ? "done" : "fail"
      c.red = d.red
      c.green = d.green
      if (d.proof) c.proof = d.proof
      for (const [k] of CHECKS) {
        const res = d[k]
        if (res) {
          c.checks[k] = res
          const summary = "summary" in res ? res.summary : `patchproof's own test: ${res.passed}/${res.total} passing`
          setCheck(c, k, res.ok ? "done" : "fail", summary)
        }
      }
      finishChecksStep(c)
      if (!c.committed) c.steps.committed = "active"
      if (!c.committed) {
        c.phase = "proven"
        c.status = `Proven in ${(d.durationMs / 1000).toFixed(1)} s. Waiting to commit.`
      }
      run.status = `${progressStatus(run)}.`
      break
    }
    case "fix.failed": {
      const c = card(e.findingId)
      if (!c) break
      c.failed = true
      c.attempt = null
      for (const a of c.history) if (a.state === "running") a.state = "stopped"
      activeStepToFail(c)
      c.phase = "failed"
      c.status = `Not fixed: ${e.reason}`
      run.status = `${progressStatus(run)}.`
      break
    }
    case "commit": {
      const c = card(e.findingId)
      if (c) {
        const prev = run.riskNow
        c.committed = true
        if (!c.cardData && typeof prev === "number") c.residual = Math.max(0, c.weight - (prev - e.riskAfter))
        c.steps.committed = "done"
        c.phase = "committed"
        c.commit = { sha: e.sha, message: e.message }
      }
      run.riskNow = e.riskAfter
      const all = allCards(run)
      run.status = `Committed ${all.filter((x) => x.committed).length} of ${all.filter((x) => !x.failed).length} proven fixes.`
      break
    }
    case "final": {
      run.final = e
      run.riskNow = e.riskAfter
      run.status = e.suite.ok && e.typecheck.ok ? "Final checks passed on the combined branch." : "Final checks failed on the combined branch."
      break
    }
    case "todo": {
      run.todo = { items: e.items || [], riskLeft: e.riskLeft }
      break
    }
    case "pr.created": {
      run.pr = { url: e.url, number: e.number, branch: e.branch }
      run.status = `Opened pull request #${e.number} from ${e.branch}.`
      break
    }
    case "pr.skipped": {
      run.prSkipped = e.reason
      run.status = `No pull request opened: ${e.reason}`
      break
    }
    case "log": {
      run.status = e.level === "info" ? e.message : `${e.level === "warn" ? "Warning" : "Error"}: ${e.message}`
      break
    }
    case "run.error": {
      run.error = e.message
      run.status = "The run stopped with an error."
      break
    }
    case "run.done": {
      run.endTs = e.ts
      run.summary = e.summary
      for (const c of allCards(run)) {
        if (c.attempt) {
          c.attempt = null
          for (const a of c.history) if (a.state === "running") a.state = "stopped"
          c.status = "Stopped before this fix finished."
        }
      }
      const s = e.summary
      if (typeof s.riskAfter === "number") run.riskNow = s.riskAfter
      if (run.riskBefore === null && typeof s.riskBefore === "number") run.riskBefore = s.riskBefore
      const secs = (s.durationMs / 1000).toFixed(1)
      const fixed = `${s.fixed} of ${s.findings} fixed`
      if (run.error) run.status = `The run ended with an error after ${secs} s. ${fixed}.`
      else if (run.replay) run.status = `Replay finished. The recorded run took ${secs} s: ${fixed}.`
      else run.status = `Done in ${secs} s: ${fixed}.`
      break
    }
    default:
      break
  }
}

// Seconds on the stopwatch. A replay runs at its speed, and once it ends shows the recorded time.
export function elapsedSeconds(run: Run, now: number): number {
  if (!run.startTs) return 0
  if (run.replay && run.endTs && run.summary) return run.summary.durationMs / 1000
  return Math.max(0, (((run.endTs ?? now) - run.startTs) * run.speed) / 1000)
}

// What the risk meter shows for one finding.
export function segment(run: Run, c: Card) {
  const name = SHORT_NAME[c.finding.ruleId] || c.finding.title
  const showNums = run.weightsExact || !!c.cardData
  const after = c.committed ? (c.residual ?? 0) : c.weight
  const label = c.committed ? (showNums ? `${name} ${c.weight} → ${after}` : name) : showNums ? `${name} ${c.weight}` : name
  const fixedPct = c.weight > 0 ? ((c.weight - after) / c.weight) * 100 : 0
  return { name, label, after, fixedPct, committed: c.committed, residual: c.committed && after > 0 }
}

export interface DiffLine {
  kind: "meta" | "file" | "hunk" | "add" | "del" | "ctx"
  text: string
}

export function parseDiff(diff: string, filesChanged?: string[]) {
  const lines: DiffLine[] = []
  let adds = 0
  let dels = 0
  let files = 0
  let inHeader = false
  for (const line of String(diff || "").replace(/\n$/, "").split("\n")) {
    let kind: DiffLine["kind"] = "ctx"
    if (line.startsWith("diff --git")) {
      kind = "meta"
      inHeader = true
      files++
    } else if (inHeader && line.startsWith("@@")) {
      kind = "hunk"
      inHeader = false
    } else if (inHeader) {
      kind = line.startsWith("---") || line.startsWith("+++") ? "file" : "meta"
    } else if (line.startsWith("@@")) kind = "hunk"
    else if (line.startsWith("+")) {
      kind = "add"
      adds++
    } else if (line.startsWith("-")) {
      kind = "del"
      dels++
    }
    lines.push({ kind, text: line || " " })
  }
  const n = (filesChanged && filesChanged.length) || files
  return { lines, summary: `Show the diff: ${n} ${n === 1 ? "file" : "files"}, +${adds} −${dels}` }
}
