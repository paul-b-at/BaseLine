// What is still left for a person to do after a run: the leaked key that code cannot cancel,
// the settings the fixes now read from the environment, and any finding nothing could fix.
// Fixed text per rule plus facts from git. No model writes these.

import { git } from "./git.ts";
import { redactText, ruleById, secretLiterals } from "./rules.ts";
import type { AttemptRecord, EvidenceCard, Finding, RuleId, TodoItem, TodoStep } from "./types.ts";

export interface Failure {
  reason: string;
  attempts: AttemptRecord[];
}

export interface TodoInput {
  repo: string; // a checkout that has the history
  base: string; // the audited commit
  findings: Finding[];
  cards: EvidenceCard[]; // fixes that were committed
  failures: Map<string, Failure>; // findingId -> why it was not fixed
  visibility?: string; // "PUBLIC", "PRIVATE", ... when GitHub told us
}

// Variables every Node app has; never something a fix introduced.
const COMMON_ENV = new Set(["NODE_ENV", "PORT", "HOME", "PATH"]);

// Environment variables that the accepted patch reads, taken from its added lines outside tests.
export function envNamesIn(diff: string): string[] {
  const names = new Set<string>();
  let counts = false;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const path = line.slice(6);
      counts = !/(^|\/)test\//.test(path) && !/\.test\.[cm]?[tj]s$/.test(path);
    } else if (counts && line.startsWith("+")) {
      for (const m of line.matchAll(/process\.env(?:\.([A-Za-z_][A-Za-z0-9_]*)|\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\])/g)) {
        const name = m[1] ?? m[2];
        if (!COMMON_ENV.has(name)) names.add(name);
      }
    }
  }
  return [...names];
}

// The first commit whose added lines contain the key. The key never goes on a command line.
async function keyAdded(repo: string, base: string, file: string): Promise<{ sha: string; date: string } | undefined> {
  const now = await git(repo, ["show", `${base}:${file}`]);
  if (now.code !== 0) return undefined;
  const keys = secretLiterals(now.stdout);
  if (!keys.length) return undefined;
  const log = await git(repo, ["log", "--reverse", "--format=%x01%h%x09%ad", "--date=short", "-p", base, "--", file]);
  if (log.code !== 0) return undefined;
  for (const block of log.stdout.split("\x01").slice(1)) {
    const [head, ...rest] = block.split("\n");
    const [sha, date] = head.split("\t");
    if (rest.some((l) => l.startsWith("+") && !l.startsWith("+++") && keys.some((k) => l.includes(k)))) {
      return /^[0-9a-f]{4,40}$/.test(sha) && /^\d{4}-\d{2}-\d{2}$/.test(date ?? "") ? { sha, date } : undefined;
    }
  }
  return undefined;
}

// A file path or name from the repository, safe inside a `code` span.
const code = (text: string) => `\`${text.replace(/[`\u0000-\u001f]/g, "")}\``;

const SETTING: Record<RuleId, (name: string) => TodoStep> = {
  "hardcoded-secret": (name) => ({ text: `${code(name)}: the key that used to be in the code. Without it the key is empty, and calls that need it fail.` }),
  "admin-route-no-auth": (name) => ({
    text: `${code(name)}: the token for the admin pages. Without it every admin request is refused. Use a long random value:`,
    command: "openssl rand -hex 32",
  }),
  "insecure-cors-headers": (name) => ({
    text: `${code(name)}: the websites that may call the API from a browser, separated by commas. Without it only the default written in the fix is allowed, which is meant for local development.`,
  }),
  "sql-injection": (name) => ({ text: `${code(name)}: read by the SQL fix.` }),
};

const MANUAL: Record<RuleId, (f: Finding) => string[]> = {
  "hardcoded-secret": (f) => [
    `In ${code(f.file)}, replace the key with ${code(`process.env.${f.meta.envName || "YOUR_KEY_NAME"} ?? ""`)}.`,
    "Add the variable name with an empty value to `.env.example`. Never write the key itself anywhere in the repository.",
  ],
  "admin-route-no-auth": (f) => [
    "Add a middleware that reads the `Authorization: Bearer <token>` header and compares it with `process.env.ADMIN_TOKEN` on every request.",
    "Answer 401 when the token is missing or `ADMIN_TOKEN` is not set, and 403 when the token is wrong.",
    `Put the middleware on every admin route in ${code(f.file)}.`,
  ],
  "insecure-cors-headers": (f) => [
    `In ${code(f.file)}, replace \`cors()\` with \`cors({ origin: allowedOrigins })\`, where the list comes from \`process.env.CORS_ORIGINS\`.`,
    "Set `Content-Security-Policy`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff` and `X-Frame-Options` on every response, and turn off `x-powered-by`.",
  ],
  "sql-injection": (f) => [
    `In ${code(f.file)}, line ${f.line}, replace every \`\${...}\` in the SQL text with a \`?\` placeholder.`,
    "Pass the values as parameters to `.all()`, `.get()` or `.run()` instead.",
  ],
};

function rotateKey(f: Finding, fixed: boolean, added: { sha: string; date: string } | undefined, visibility?: string): TodoItem {
  const rule = ruleById(f.ruleId);
  const env = (f.meta.envNames || f.meta.envName || "").split(",").filter(Boolean);
  const where = env.length ? env.map(code).join(", ") : "an environment variable";
  const since = added ? `The key was added in commit ${code(added.sha)} on ${added.date} and can be read in the git history since then.` : "The key can still be read in the git history.";
  const who =
    visibility === "PUBLIC"
      ? " This repository is public, so treat the key as known to others."
      : visibility
        ? " Everyone with access to the repository can read it."
        : "";
  const steps: TodoStep[] = [
    { text: "Cancel the old key with the service that issued it, and create a new one." },
    { text: `Put the new key in ${where} where the app runs: your hosting settings, your CI secrets, and a local \`.env\` file that git ignores. Never in the code.` },
    { text: `Check that service's logs for use of the old key${added ? ` since ${added.date}` : ""}. Anything you did not do yourself is someone else using it.` },
  ];
  if (visibility) steps.push({ text: "On GitHub, turn on secret scanning and push protection for the repository (Settings, Code security), so the next key is stopped before it is pushed." });
  steps.push({
    text: "Remove the key from the git history. Do this after cancelling the key, not instead of it.",
    optional: true,
    command: "printf '%s==>REMOVED\\n' 'PASTE_THE_OLD_KEY_HERE' > replace.txt\ngit filter-repo --replace-text replace.txt && rm replace.txt",
    note: `Needs git-filter-repo and a fresh clone. It rewrites every commit${added ? ` since ${added.sha}` : ""}: everyone has to clone again, open pull requests have to be redone, and copies that already exist (forks, clones, caches) keep the key.`,
  });
  return {
    id: "rotate-key",
    kind: "residual",
    title: "Cancel the leaked key and issue a new one",
    why: `${since}${who} Taking it out of the code does not cancel it.`,
    risk: fixed ? rule.residualWeight : undefined,
    findingId: f.id,
    steps,
  };
}

export async function buildTodo(input: TodoInput): Promise<TodoItem[]> {
  const items: TodoItem[] = [];
  const fixed = new Map(input.cards.map((c) => [c.findingId, c]));

  // 1. A leaked key stays leaked, whether or not the code was fixed.
  const coveredEnv = new Set<string>();
  for (const f of input.findings.filter((x) => x.ruleId === "hardcoded-secret")) {
    const added = await keyAdded(input.repo, input.base, f.file).catch(() => undefined);
    items.push(rotateKey(f, fixed.has(f.id), added, input.visibility));
    for (const n of (f.meta.envNames || f.meta.envName || "").split(",")) if (n) coveredEnv.add(n);
    break; // one checklist per run, like one fix per rule
  }

  // 2. Settings the committed fixes read from the environment.
  const settings: TodoStep[] = [];
  const seen = new Set<string>(coveredEnv);
  for (const c of input.cards) {
    for (const name of envNamesIn(c.diff)) {
      if (seen.has(name)) continue;
      seen.add(name);
      settings.push(SETTING[c.ruleId](name));
    }
  }
  if (settings.length) {
    items.push({
      id: "settings",
      kind: "setting",
      title: `Set ${settings.length} new setting${settings.length === 1 ? "" : "s"} where the app runs, before you merge`,
      why: "The fixes read these from the environment instead of the code. They are not in the repository, so the app does not have them until you set them.",
      steps: settings,
    });
  }

  // 3. Findings that are still open.
  for (const f of input.findings) {
    if (fixed.has(f.id)) continue;
    const rule = ruleById(f.ruleId);
    const fail = input.failures.get(f.id);
    const tried = fail?.attempts.length
      ? ` patchproof tried ${fail.attempts.length} time${fail.attempts.length === 1 ? "" : "s"} and accepted nothing: ${fail.attempts.map((a) => `${a.source} #${a.attempt}: ${a.reason ?? "rejected"}`).join("; ")}.`
      : fail
        ? ` ${fail.reason}`
        : "";
    items.push({
      id: `manual:${f.id}`,
      kind: "manual",
      title: `Fix by hand: ${f.title}`,
      why: redactText(`Still open at ${code(`${f.file}:${f.line}`)}.${tried}`),
      risk: rule.weight,
      findingId: f.id,
      steps: [
        ...MANUAL[f.ruleId](f).map((text) => ({ text })),
        { text: `Write a test at ${code(rule.testFile)} that fails on the current code, then run patchproof again: the finding must be gone.` },
      ],
    });
  }
  return items;
}
