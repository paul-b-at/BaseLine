import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listFiles } from "./git.ts";
import type { Finding, Rule, RuleId, SourceFile } from "./types.ts";

// ---------- shared helpers ----------

export const SECRET_PATTERNS: RegExp[] = [
  /\b(?:lsk|sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{16,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/,
  /\b(?:api[_-]?key|secret|token|password|passwd)\w*["']?\s*[:=]\s*["'][A-Za-z0-9_\-+/=]{16,}["']/i,
];

const AUTH_NAMES = /\b(requireAdmin|requireAuth|requireUser|authenticate\w*|ensureAdmin|ensureAuth\w*|isAdmin|verifyToken|checkAuth)\b/;

function isTest(path: string): boolean {
  return /(^|\/)(test|tests|__tests__)\//.test(path) || /\.(test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function isCode(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path);
}

export function scannable(path: string): boolean {
  if (isTest(path)) return false;
  if (/(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(path)) return false;
  if (/(^|\/)\.env\.example$/.test(path)) return false;
  return isCode(path) || /\.(json|ya?ml|env|toml|ini)$/.test(path) || /(^|\/)\.env(\.\w+)?$/.test(path);
}

// Every secret-looking literal in a text, for the "fix must not re-add the key" check.
export function secretLiterals(text: string): string[] {
  const out = new Set<string>();
  for (const re of SECRET_PATTERNS.slice(0, 3)) {
    for (const m of text.matchAll(new RegExp(re.source, re.flags + "g"))) out.add(m[0]);
  }
  return [...out];
}

export function redactText(text: string): string {
  return text.split("\n").map(redact).join("\n");
}

// Drops comments so an identifier in a comment can't satisfy a check. Keeps "://" in URLs.
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, "")) // keep newlines so line numbers hold
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

export function redact(line: string): string {
  let out = line;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), (m) => {
      const q = m.search(/["'][^"']*$/);
      if (q > 0) return m.slice(0, q + 1) + m.slice(q + 1, q + 10) + "•••" + m.slice(-1);
      return m.slice(0, 9) + "•••";
    });
  }
  return out;
}

function finding(rule: Rule, file: string, lines: number[], src: SourceFile, why: string, meta: Record<string, string> = {}): Finding {
  const line = lines[0];
  return {
    id: `${rule.id}:${file}`,
    ruleId: rule.id,
    title: rule.title,
    severity: rule.severity,
    cwe: rule.cwe,
    file,
    line,
    lines,
    snippet: redact(src.lines[line - 1].trim()),
    why,
    meta: { ...meta, weight: String(rule.weight) },
  };
}

function toEnvName(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase();
}

// ---------- rules ----------

const hardcodedSecret: Rule = {
  id: "hardcoded-secret",
  title: "Hardcoded API secret in source",
  severity: "critical",
  cwe: "CWE-798",
  weight: 9,
  residualWeight: 3,
  residualNote: "The old key is still in git history. Rotate it with the provider; removing it from code does not revoke it.",
  testFile: "test/security/hardcoded-secret.test.ts",
  detect(files) {
    const out: Finding[] = [];
    for (const f of files) {
      if (!scannable(f.path)) continue;
      const hits: number[] = [];
      const envNames: string[] = [];
      const keys: string[] = [];
      f.lines.forEach((text, i) => {
        if (SECRET_PATTERNS.some((re) => re.test(text))) {
          hits.push(i + 1);
          const key = text.match(/(\w+)["']?\s*[:=]\s*["'`]/)?.[1] ?? "API_KEY";
          keys.push(key);
          envNames.push(toEnvName(key));
        }
      });
      if (hits.length) {
        out.push(
          finding(this, f.path, hits, f, "A live credential is committed to source, so anyone with read access to the repo can use it.", {
            key: keys[0],
            envName: envNames[0],
            envNames: envNames.join(","),
          }),
        );
      }
    }
    return out;
  },
  allowedFiles(fd) {
    return [fd.file, ".env.example", this.testFile];
  },
};

const ROUTE_RE = /\.(get|post|put|patch|delete|all)\(\s*(["'`])([^"'`]*\/admin\b[^"'`]*)\2/;

const adminRouteNoAuth: Rule = {
  id: "admin-route-no-auth",
  title: "Admin route without authentication",
  severity: "critical",
  cwe: "CWE-306",
  weight: 8,
  residualWeight: 0,
  testFile: "test/security/admin-route-no-auth.test.ts",
  detect(files) {
    const out: Finding[] = [];
    for (const f of files) {
      if (!isCode(f.path) || isTest(f.path)) continue;
      // A router-level guard protects every route in the file.
      const code = stripComments(f.text).split("\n");
      if (code.some((l) => /\.use\(/.test(l) && AUTH_NAMES.test(l))) continue;
      const hits: number[] = [];
      const routes: string[] = [];
      f.lines.forEach((text, i) => {
        const m = text.match(ROUTE_RE);
        if (m && !AUTH_NAMES.test(code[i] ?? "")) {
          hits.push(i + 1);
          routes.push(`${m[1].toUpperCase()} ${m[3]}`);
        }
      });
      if (hits.length) {
        const firstGet = routes.find((r) => r.startsWith("GET ") && !r.includes(":"))?.slice(4) ?? "";
        out.push(
          finding(this, f.path, hits, f, `${routes.length} admin endpoint(s) respond to anyone: ${routes.join(", ")}.`, {
            routes: routes.join("|"),
            probePath: firstGet,
          }),
        );
      }
    }
    return out;
  },
  allowedFiles(fd) {
    return [fd.file, "src/middleware/requireAdmin.ts", this.testFile];
  },
};

const insecureCorsHeaders: Rule = {
  id: "insecure-cors-headers",
  title: "Wildcard CORS and missing security headers",
  severity: "medium",
  cwe: "CWE-942",
  weight: 4,
  residualWeight: 0,
  testFile: "test/security/insecure-cors-headers.test.ts",
  detect(files) {
    const out: Finding[] = [];
    const hasHeaders = files.some(
      (f) => isCode(f.path) && !isTest(f.path) && /helmet\(|x-content-type-options/i.test(stripComments(f.text)),
    );
    for (const f of files) {
      if (!isCode(f.path) || isTest(f.path)) continue;
      const appLine = f.lines.findIndex((l) => /\bexpress\(\s*\)/.test(l));
      if (appLine < 0) continue;
      const corsLines: number[] = [];
      f.lines.forEach((l, i) => {
        if (/\bcors\(\s*\)/.test(l) || /origin\s*:\s*(["'`]\*["'`]|true)\b/.test(l)) corsLines.push(i + 1);
      });
      if (!corsLines.length && hasHeaders) continue;
      const problems: string[] = [];
      if (corsLines.length) problems.push("CORS allows every origin");
      if (!hasHeaders) problems.push("no security headers (CSP, HSTS, nosniff, frame options) are set");
      const lines = corsLines.length ? corsLines : [appLine + 1];
      out.push(finding(this, f.path, lines, f, `${problems.join(" and ")}.`, { appLine: String(appLine + 1) }));
    }
    return out;
  },
  allowedFiles(fd) {
    return [fd.file, "src/middleware/securityHeaders.ts", this.testFile];
  },
};

// A real statement shape, not just a keyword: "could not delete local branch ${b}" is not SQL.
const SQL_SHAPE = /\b(SELECT\b[\s\S]*\bFROM|INSERT\s+INTO|UPDATE\b[\s\S]*\bSET|DELETE\s+FROM)\b/i;
// SQL text built with ${...} or string concatenation.
function buildsSql(line: string): boolean {
  for (const m of line.matchAll(/`[^`]*`?/g)) {
    if (m[0].includes("${") && SQL_SHAPE.test(m[0])) return true;
  }
  for (const m of line.matchAll(/("[^"]*"|'[^']*')\s*\+/g)) {
    if (SQL_SHAPE.test(m[1])) return true;
  }
  return false;
}

const sqlInjection: Rule = {
  id: "sql-injection",
  title: "SQL query built from user input",
  severity: "critical",
  cwe: "CWE-89",
  weight: 9,
  residualWeight: 0,
  testFile: "test/security/sql-injection.test.ts",
  detect(files) {
    const out: Finding[] = [];
    for (const f of files) {
      if (!isCode(f.path) || isTest(f.path)) continue;
      const hits: number[] = [];
      f.lines.forEach((l, i) => {
        if (buildsSql(l)) hits.push(i + 1);
      });
      if (!hits.length) continue;
      // Find the route and query parameter feeding the query, for the regression test.
      const before = f.lines.slice(0, hits[0]).join("\n");
      const route = [...before.matchAll(/\.(get|post)\(\s*["'`]([^"'`]+)["'`]/g)].pop();
      const param = f.text.match(/req\.query\.(\w+)/)?.[1] ?? "q";
      out.push(
        finding(this, f.path, hits, f, "User input is pasted into SQL text, so a crafted value can change the query and read hidden data.", {
          method: route?.[1]?.toUpperCase() ?? "GET",
          route: route?.[2] ?? "",
          param,
        }),
      );
    }
    return out;
  },
  allowedFiles(fd) {
    return [fd.file, this.testFile];
  },
};

export const RULES: Rule[] = [hardcodedSecret, adminRouteNoAuth, insecureCorsHeaders, sqlInjection];

export function ruleById(id: RuleId): Rule {
  const r = RULES.find((x) => x.id === id);
  if (!r) throw new Error(`unknown rule ${id}`);
  return r;
}

// ---------- scanning ----------

export async function loadSources(repo: string): Promise<SourceFile[]> {
  const paths = await listFiles(repo);
  const out: SourceFile[] = [];
  for (const path of paths) {
    if (!scannable(path) && !isCode(path)) continue;
    let text: string;
    try {
      text = readFileSync(join(repo, path), "utf8");
    } catch {
      continue;
    }
    if (text.includes("\u0000")) continue;
    out.push({ path, text, lines: text.split("\n") });
  }
  return out;
}

export async function scan(repo: string, only?: RuleId[]): Promise<{ findings: Finding[]; filesScanned: number }> {
  const files = await loadSources(repo);
  const rules = only ? RULES.filter((r) => only.includes(r.id)) : RULES;
  return { findings: rules.flatMap((r) => r.detect(files)), filesScanned: files.length };
}

export function riskOf(findings: Finding[]): number {
  return findings.reduce((sum, f) => sum + ruleById(f.ruleId).weight, 0);
}
