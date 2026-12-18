import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { run, tail } from "./exec.ts";
import { SECRET_PATTERNS } from "./rules.ts";
import type { Config } from "./config.ts";
import type { Finding, Rule } from "./types.ts";

// Grok may read and edit files in the finding's worktree, nothing else: no shell, no web, no memory.
export const GROK_TOOLS = "Read,Write,StrReplace,Grep,Glob";

function hints(f: Finding, rule: Rule, config: Config): string {
  const appImport = posix.relative(posix.dirname(rule.testFile), config.app.module);
  const httpTest = `In the test, start the app with \`${config.app.factory}\` imported from "${appImport}" on port 0 (127.0.0.1) inside the test and close it afterwards; use the global fetch.`;
  switch (f.ruleId) {
    case "hardcoded-secret":
      return [
        `Read the value from process.env.${f.meta.envName} instead (use ?? "" as the fallback). Add a line "${f.meta.envName}=" to .env.example.`,
        `Replace any comment that describes the key with one saying it comes from the environment and that the old key must be rotated because it is still in git history.`,
        `The test must assert that no file under src/ matches any of these patterns: ${SECRET_PATTERNS.map((r) => r.toString()).join("  ")}, and that after setting process.env.${f.meta.envName} the config module (imported dynamically) uses that value.`,
      ].join("\n");
    case "admin-route-no-auth":
      return [
        `Create src/middleware/requireAdmin.ts exporting requireAdmin: it accepts "Authorization: Bearer <token>" only when the token equals process.env.ADMIN_TOKEN (compare with crypto.timingSafeEqual). Respond 401 when the token or ADMIN_TOKEN is missing, 403 when it is wrong.`,
        `Add requireAdmin to every admin route in ${f.file} (${f.meta.routes.replaceAll("|", ", ")}).`,
        httpTest,
        `The test sets process.env.ADMIN_TOKEN, then checks GET ${f.meta.probePath}: 401 without a token, 403 with a wrong token, 200 with the right one.`,
      ].join("\n");
    case "insecure-cors-headers":
      return [
        `Create src/middleware/securityHeaders.ts exporting allowedOrigins (from process.env.CORS_ORIGINS, comma-separated, default "http://localhost:5173") and a securityHeaders middleware that sets Content-Security-Policy "default-src 'none'; frame-ancestors 'none'", Strict-Transport-Security, X-Content-Type-Options nosniff, X-Frame-Options DENY and Referrer-Policy no-referrer.`,
        `In ${f.file}: call app.disable("x-powered-by"), app.use(securityHeaders), and pass { origin: allowedOrigins } to cors.`,
        httpTest,
        `The test requests /health: Origin https://evil.example gets no Access-Control-Allow-Origin header; Origin http://localhost:5173 is allowed; the security headers are present; X-Powered-By is absent.`,
      ].join("\n");
    case "sql-injection":
      return [
        `Use a parameterized query: replace every \${...} in the SQL text with a ? placeholder and pass the values as arguments to the query call. Never build SQL from strings.`,
        httpTest,
        `The test calls ${f.meta.method} ${f.meta.route}?${f.meta.param}=<value>: the value "' OR 1=1 --" must return status 200 and an empty JSON array, and "O'Brien" must return status 200.`,
      ].join("\n");
  }
}

export function buildPrompt(f: Finding, rule: Rule, config: Config, feedback: string): string {
  return `You are fixing exactly one confirmed security finding in this repository (the current directory).

Finding
- Rule: ${rule.id}: ${rule.title} (${rule.cwe})
- Location: ${f.file}, line(s) ${f.lines.join(", ")}
- Code: ${f.snippet}
- Why it matters: ${f.why}

Do exactly two things, using only your file tools:
1. Create the regression test ${rule.testFile} with node:test and node:assert/strict. It must FAIL on the current code because an assertion fails (not because of an import or syntax error), and PASS once the fix is in.
2. Make the smallest code change that fixes the finding.

You may only create or edit these files: ${rule.allowedFiles(f).join(", ")}. Any change to another file rejects your work.
Do not edit existing tests, do not add dependencies, do not run commands.
Node 24 runs the TypeScript directly: relative imports must end in .ts, type-only imports must use "import type", and enums, namespaces and constructor parameter properties are not allowed.

How to fix this one:
${hints(f, rule, config)}
${feedback ? `\nYour previous attempt was rejected: ${feedback}\nFix that problem this time.\n` : ""}
When you are done, reply with one short sentence.`;
}

export interface GrokResult {
  ok: boolean;
  reason?: string;
  output: string;
  ms: number;
}

export async function runGrok(dir: string, f: Finding, rule: Rule, config: Config, feedback: string): Promise<GrokResult> {
  const rulesFile = join(config.projectRoot, ".cursor", "rules", "security-fixes.mdc");
  const args = [
    "-p",
    buildPrompt(f, rule, config, feedback),
    "--cwd",
    dir,
    "--tools",
    GROK_TOOLS,
    // --tools filters built-in tools only; MCP meta-tools must be denied separately.
    "--disallowed-tools",
    "CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources",
    "--disable-web-search",
    "--no-memory",
    "--no-subagents",
    "--no-plan",
    "--always-approve",
    "--max-turns",
    String(config.grok.maxTurns),
    "--output-format",
    "plain",
  ];
  // "--rules=<text>" form: the rule file starts with "---" frontmatter, which a separate argument would parse as a flag.
  if (existsSync(rulesFile)) args.push(`--rules=${readFileSync(rulesFile, "utf8")}`);
  if (config.grok.model) args.push("--model", config.grok.model);
  if (config.grok.reasoningEffort) args.push("--reasoning-effort", config.grok.reasoningEffort);
  // When patchproof itself runs inside Grok Build, don't let the nested fix calls inherit its agent.
  const env = { ...process.env };
  delete env.GROK_AGENT;
  const r = await run("grok", args, { cwd: dir, timeoutMs: config.grok.timeoutMs, env });
  const output = tail((r.stdout + "\n" + r.stderr).trim(), 20);
  if (r.timedOut) return { ok: false, reason: `Grok did not finish within ${Math.round(config.grok.timeoutMs / 1000)} s`, output, ms: r.ms };
  if (r.code !== 0) return { ok: false, reason: `Grok exited with code ${r.code}: ${output.split("\n").pop() ?? ""}`, output, ms: r.ms };
  return { ok: true, output, ms: r.ms };
}
