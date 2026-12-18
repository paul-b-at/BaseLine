// The attack, before and after: one real request per finding, sent to the original code and
// to the patched code. Evidence a person can read without trusting a test name.
// The app under test runs in a child process with a stripped environment and an empty HOME;
// the requests are made from here. Only ever aimed at a local copy of the target repo.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { redact, redactText, secretLiterals } from "./rules.ts";
import { TEST_ENV } from "./verify.ts";
import type { Config } from "./config.ts";
import type { Finding, ProbeResult } from "./types.ts";

const START_MS = 10_000;
const REQUEST_MS = 5_000;
const SQL_PAYLOAD = "' OR 1=1 --";
const EVIL_ORIGIN = "https://evil.example";
const DEFAULT_LOCAL_URL = "http://localhost:3000";

// POSIX single quotes: nothing inside them is expanded, so a route or path taken from the
// scanned repository can never turn the suggested command into something else.
function shq(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

// Evidence text ends up in a terminal, a web page and a public pull request: no control
// characters (terminal escapes), no secrets, bounded length.
function clean(text: string, max = 200): string {
  const one = redact(text.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim());
  return one.length > max ? `${one.slice(0, max)}…` : one;
}

export interface Attack {
  attack: string; // plain language
  request: string; // what is sent
  command: string; // copyable, against the locally running app
}

export function describeAttack(f: Finding, config: Config): Attack {
  // Where the target's own start command serves it, for the copyable command.
  const local = config.app.localUrl ?? DEFAULT_LOCAL_URL;
  switch (f.ruleId) {
    case "sql-injection": {
      const path = `${f.meta.route}?${f.meta.param}=`;
      return {
        attack: "Send an injection payload to the search",
        request: `${f.meta.method} ${path}${SQL_PAYLOAD}`,
        command: `curl -s ${shq(`${local}${path}${encodeURIComponent(SQL_PAYLOAD).replace(/'/g, "%27")}`)}`,
      };
    }
    case "admin-route-no-auth":
      return {
        attack: "Open an admin page without logging in",
        request: `GET ${f.meta.probePath} (no Authorization header)`,
        command: `curl -si ${shq(`${local}${f.meta.probePath}`)}`,
      };
    case "insecure-cors-headers":
      return {
        attack: "Call the API from another website",
        request: `GET /health with Origin: ${EVIL_ORIGIN}`,
        command: `curl -si -H ${shq(`Origin: ${EVIL_ORIGIN}`)} ${shq(`${local}/health`)}`,
      };
    case "hardcoded-secret":
      return {
        attack: "Read the key straight from the source",
        request: `Search ${f.file} for a live key`,
        command: `grep -nE '(lsk|sk|rk|pk)_(live|test)_' -- ${shq(f.file)}`,
      };
  }
}

async function withApp<T>(dir: string, config: Config, fn: (base: string) => Promise<T>): Promise<T> {
  const tmp = mkdtempSync(join(tmpdir(), "patchproof-probe-"));
  const home = join(tmp, "home");
  mkdirSync(home);
  const boot = join(tmp, "serve.mjs");
  writeFileSync(
    boot,
    [
      `const mod = await import(${JSON.stringify(pathToFileURL(join(dir, config.app.module)).href)});`,
      `const server = mod[${JSON.stringify(config.app.factory)}]().listen(0, "127.0.0.1", () => {`,
      `  console.log("PATCHPROOF_PORT " + server.address().port);`,
      `});`,
      "",
    ].join("\n"),
  );
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", boot], {
    cwd: dir,
    env: { ...TEST_ENV, HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the app did not start")), START_MS);
      let out = "";
      let err = "";
      child.stdout.on("data", (b: Buffer) => {
        out += b.toString();
        const m = out.match(/PATCHPROOF_PORT (\d+)/);
        if (m) {
          clearTimeout(timer);
          resolve(Number(m[1]));
        }
      });
      child.stderr.on("data", (b: Buffer) => (err += b.toString()));
      child.on("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`the app exited before listening (code ${code}): ${err.trim().split("\n").pop() ?? ""}`));
      });
    });
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    child.kill("SIGKILL");
    rmSync(tmp, { recursive: true, force: true });
  }
}

function get(url: string, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(url, { headers, signal: AbortSignal.timeout(REQUEST_MS) });
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Field names of the returned records, never their values: evidence goes into a public pull
// request, and whatever a leaking endpoint returns does not belong there.
function fieldNames(rows: unknown[]): string {
  const first = rows[0];
  if (!first || typeof first !== "object") return "";
  const keys = Object.keys(first).slice(0, 6);
  return keys.length ? ` (fields: ${keys.join(", ")})` : "";
}

// Runs the attack against the code in `dir`. `exploited` means the attack worked.
export async function probe(dir: string, f: Finding, config: Config): Promise<ProbeResult> {
  const r = await runProbe(dir, f, config);
  return { status: clean(r.status, 20), exploited: r.exploited, detail: clean(r.detail) };
}

async function runProbe(dir: string, f: Finding, config: Config): Promise<ProbeResult> {
  if (f.ruleId === "hardcoded-secret") {
    const text = readFileSync(join(dir, f.file), "utf8");
    const keys = secretLiterals(text);
    if (keys.length) {
      const line = text.split("\n").findIndex((l) => keys.some((k) => l.includes(k))) + 1;
      return { status: "found", exploited: true, detail: `${f.file}:${line} holds a live key in plain text (${redactText(keys[0])})` };
    }
    const fromEnv = f.meta.envName && text.includes(`process.env.${f.meta.envName}`);
    return { status: "not found", exploited: false, detail: `no key in ${f.file}${fromEnv ? `; the value comes from process.env.${f.meta.envName}` : ""}` };
  }
  return withApp(dir, config, async (base): Promise<ProbeResult> => {
    switch (f.ruleId) {
      case "sql-injection": {
        const path = `${f.meta.route}?${f.meta.param}=`;
        const [normal, attack] = await Promise.all([get(`${base}${f.meta.route}`), get(`${base}${path}${encodeURIComponent(SQL_PAYLOAD)}`)]);
        const body = await attack.text();
        let rows: unknown[] = [];
        let visible: unknown[] = [];
        try {
          const parsed: unknown = JSON.parse(body);
          if (Array.isArray(parsed)) rows = parsed;
          const n: unknown = await normal.json();
          if (Array.isArray(n)) visible = n;
        } catch {
          return { status: String(attack.status), exploited: false, detail: clean(body, 110) };
        }
        const seen = new Set(visible.map((r) => JSON.stringify(r)));
        const hidden = rows.filter((r) => !seen.has(JSON.stringify(r)));
        const name = (r: unknown) => clean(String((r as { name?: unknown })?.name ?? JSON.stringify(r)), 40);
        if (hidden.length) {
          return {
            status: String(attack.status),
            exploited: true,
            detail: `${plural(rows.length, "row")} came back, ${hidden.length} of them hidden: ${hidden.slice(0, 2).map((r) => `"${name(r)}"`).join(", ")}${hidden.length > 2 ? ", …" : ""}`,
          };
        }
        return { status: String(attack.status), exploited: false, detail: `${plural(rows.length, "row")} came back${rows.length ? " (public ones only)" : ""}` };
      }
      case "admin-route-no-auth": {
        const res = await get(`${base}${f.meta.probePath}`);
        const body = await res.text();
        if (res.status === 200) {
          let what = "the page was returned to an anonymous visitor";
          try {
            const parsed: unknown = JSON.parse(body);
            if (Array.isArray(parsed)) what = `${plural(parsed.length, "record")} returned to an anonymous visitor${fieldNames(parsed)}`;
          } catch {
            // not JSON: the status alone is the evidence
          }
          return { status: "200", exploited: true, detail: what };
        }
        return { status: String(res.status), exploited: false, detail: `refused: ${clean(body, 90)}` };
      }
      case "insecure-cors-headers": {
        const res = await get(`${base}/health`, { Origin: EVIL_ORIGIN });
        const acao = res.headers.get("access-control-allow-origin");
        const csp = res.headers.get("content-security-policy");
        const exploited = acao === "*" || acao === EVIL_ORIGIN;
        return {
          status: String(res.status),
          exploited,
          detail: `${acao ? `Access-Control-Allow-Origin: ${acao}` : "no Access-Control-Allow-Origin for that site"}; ${csp ? "Content-Security-Policy set" : "no Content-Security-Policy"}`,
        };
      }
      default:
        return { status: "n/a", exploited: false, detail: "no probe for this rule" };
    }
  });
}
