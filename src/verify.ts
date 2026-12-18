import { run, splitCommand, tail } from "./exec.ts";
import { redact, scan } from "./rules.ts";
import type { Config } from "./config.ts";
import type { CheckResult, Finding, TestReport } from "./types.ts";

// Tests and the code under test may have been written by a model: give them only what
// npm and node need, never tokens or API keys from the parent environment.
const PASS_THROUGH = ["PATH", "HOME", "TMPDIR", "LANG", "LC_ALL", "USER", "SHELL", "TERM"];
export const TEST_ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(PASS_THROUGH.filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])),
  NODE_ENV: "test",
  FORCE_COLOR: "0",
  NO_COLOR: "1",
};

const redactLines = (text: string) => text.split("\n").map(redact).join("\n");

// Parses node:test TAP output into a compact report. `assertionFailure` separates a real red
// (an assertion failed) from a test file that merely failed to load.
export function parseTap(raw: string, code: number, ms: number): TestReport {
  const out = redactLines(raw);
  const lines = out.split("\n");
  const summary: string[] = [];
  let assertionFailure = false;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(\s*)(not ok|ok) \d+ - (.+?)(\s+#\s*(SKIP|TODO).*)?$/);
    if (!m) continue;
    // Top-level file wrappers have no indentation and a path-like name; skip them if they passed.
    const name = m[3].trim();
    if (m[2] === "ok") {
      if (!/\.test\.[cm]?[jt]s$/.test(name)) summary.push(`✔ ${name}`);
      continue;
    }
    let detail = "";
    let expected: string | undefined;
    let actual: string | undefined;
    for (let j = i + 1; j < lines.length && j < i + 60; j++) {
      const l = lines[j];
      if (/^\s*(not ok|ok) \d+ - /.test(l)) break;
      if (/code: '?ERR_ASSERTION'?/.test(l)) assertionFailure = true;
      const e = l.match(/^\s*error:\s*(.*)$/);
      if (e && !detail) {
        detail = e[1].replace(/^['"]|['"]$/g, "");
        if (/^[|>]-?$/.test(detail)) detail = (lines[j + 1] ?? "").trim();
      }
      const ex = l.match(/^\s*expected:\s*(.*)$/);
      if (ex && expected === undefined) expected = ex[1].trim();
      const ac = l.match(/^\s*actual:\s*(.*)$/);
      if (ac && actual === undefined) actual = ac[1].trim();
    }
    // YAML block scalars (|-) and empty values don't render on one line: fall back to the message.
    const simple = (v: string | undefined) => v !== undefined && v !== "" && !/^[|>][-+]?$/.test(v);
    const show = (v: string) => (v === "~" ? "null" : v);
    const why = simple(expected) && simple(actual) ? `expected ${show(expected!)}, got ${show(actual!)}` : detail;
    summary.push(`✖ ${name}${why ? ` — ${why.slice(0, 140)}` : ""}`);
  }
  const num = (label: string) => Number(out.match(new RegExp(`^# ${label} (\\d+)`, "m"))?.[1] ?? 0);
  return {
    ok: code === 0,
    total: num("tests"),
    passed: num("pass"),
    failed: num("fail"),
    assertionFailure,
    lines: summary.length ? summary : tail(out, 8).split("\n"),
    ms,
  };
}

export async function runTestFile(dir: string, testFile: string, config: Config): Promise<TestReport> {
  const [cmd, args] = splitCommand(config.commands.testFile);
  const r = await run(cmd, [...args, testFile], { cwd: dir, env: TEST_ENV, timeoutMs: 60_000 });
  return parseTap(r.stdout + "\n" + r.stderr, r.timedOut ? 124 : r.code, r.ms);
}

async function check(dir: string, command: string, label: string): Promise<CheckResult> {
  const [cmd, args] = splitCommand(command);
  const r = await run(cmd, args, { cwd: dir, env: TEST_ENV, timeoutMs: 120_000 });
  const out = redactLines((r.stdout + "\n" + r.stderr).trim());
  const pass = out.match(/^ℹ pass (\d+)/m)?.[1] ?? out.match(/^# pass (\d+)/m)?.[1];
  const fail = out.match(/^ℹ fail (\d+)/m)?.[1] ?? out.match(/^# fail (\d+)/m)?.[1];
  const counts = pass !== undefined ? ` (${pass} passed, ${fail ?? 0} failed)` : "";
  return {
    ok: r.code === 0 && !r.timedOut,
    summary: r.code === 0 ? `${label} passed${counts}` : `${label} failed${r.timedOut ? " (timed out)" : counts}`,
    output: tail(out, 40),
    ms: r.ms,
  };
}

export function runSuite(dir: string, config: Config): Promise<CheckResult> {
  return check(dir, config.commands.testSuite, "Test suite");
}

export function runTypecheck(dir: string, config: Config): Promise<CheckResult> {
  return check(dir, config.commands.typecheck, "Typecheck");
}

export async function rescan(dir: string, f: Finding): Promise<CheckResult> {
  const started = Date.now();
  const { findings } = await scan(dir, [f.ruleId]);
  const still = findings.filter((x) => x.file === f.file);
  return {
    ok: still.length === 0,
    summary: still.length === 0 ? `Rule ${f.ruleId} no longer fires` : `Rule ${f.ruleId} still fires at ${still.map((x) => `${x.file}:${x.line}`).join(", ")}`,
    output: still.map((x) => `${x.file}:${x.line}  ${x.snippet}`).join("\n"),
    ms: Date.now() - started,
  };
}
