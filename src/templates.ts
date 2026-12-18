// Deterministic fallback fixes, plus patchproof's own reference test for each rule.
// The fixes keep the demo independent of a model call; the reference tests double as an
// independent oracle for Grok's patches (Grok writes its own test too, but must also pass ours).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative } from "node:path";
import { SECRET_PATTERNS, ruleById } from "./rules.ts";
import type { Config } from "./config.ts";
import type { Finding, RuleId } from "./types.ts";

type Fixer = (dir: string, f: Finding, config: Config) => void;
type TestWriter = (f: Finding, config: Config, testFile: string) => string;

function read(dir: string, file: string): string {
  return readFileSync(join(dir, file), "utf8");
}

export function write(dir: string, file: string, text: string): void {
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  writeFileSync(join(dir, file), text);
}

// Relative import specifier from one repo file to another, always starting with ./ or ../
function importPath(fromFile: string, toFile: string): string {
  const rel = relative(dirname(fromFile), toFile).split("\\").join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function testImport(testFile: string, target: string): string {
  const rel = posix.relative(posix.dirname(testFile), target);
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function addImport(text: string, statement: string): string {
  if (text.includes(statement)) return text;
  const lines = text.split("\n");
  let last = -1;
  lines.forEach((l, i) => {
    if (/^import\s/.test(l)) last = i;
  });
  lines.splice(last + 1, 0, statement);
  return lines.join("\n");
}

// Shared preamble for HTTP regression tests: start the app on an ephemeral port.
function serverHelper(testFile: string, config: Config): string {
  return `import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { ${config.app.factory} } from "${testImport(testFile, config.app.module)}";

async function withServer(fn: (base: string) => Promise<void>): Promise<void> {
  const server = ${config.app.factory}().listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(\`http://127.0.0.1:\${port}\`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
`;
}

// ---------- hardcoded-secret ----------

function envNamesOf(f: Finding): string[] {
  return (f.meta.envNames || f.meta.envName || "API_KEY").split(",");
}

const fixSecret: Fixer = (dir, f) => {
  const envNames = envNamesOf(f);
  const lines = read(dir, f.file).split("\n");
  f.lines.forEach((ln, idx) => {
    const envName = envNames[idx] ?? envNames[0];
    lines[ln - 1] = lines[ln - 1].replace(/(["'`])([^"'`]+)\1/g, (whole, _q, inner: string) =>
      SECRET_PATTERNS.some((re) => re.test(inner) || re.test(whole)) ? `process.env.${envName} ?? ""` : whole,
    );
    const prev = lines[ln - 2];
    if (prev !== undefined && /^\s*\/\//.test(prev)) {
      const indent = prev.match(/^\s*/)?.[0] ?? "";
      lines[ln - 2] = `${indent}// Set ${envName} in the environment. The old key is still in git history: rotate it.`;
    }
  });
  write(dir, f.file, lines.join("\n"));

  const examplePath = join(dir, ".env.example");
  let example = existsSync(examplePath) ? readFileSync(examplePath, "utf8") : "";
  for (const name of new Set(envNames)) {
    if (!new RegExp(`^${name}=`, "m").test(example)) example += `${example && !example.endsWith("\n") ? "\n" : ""}${name}=\n`;
  }
  writeFileSync(examplePath, example);
};

const testSecret: TestWriter = (f, _config, testFile) => {
  const firstEnv = envNamesOf(f)[0];
  return `import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SECRET_PATTERNS = [
${SECRET_PATTERNS.map((re) => `  ${re.toString()},`).join("\n")}
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

test("no hardcoded secrets remain under src/", () => {
  for (const file of sourceFiles("src")) {
    const text = readFileSync(file, "utf8");
    for (const re of SECRET_PATTERNS) {
      assert.ok(!re.test(text), \`\${file} still contains a hardcoded secret\`);
    }
  }
});

test("${firstEnv} is read from the environment", async () => {
  process.env.${firstEnv} = "value-from-environment";
  const mod = await import("${testImport(testFile, f.file)}");
  assert.ok(JSON.stringify(mod).includes("value-from-environment"), "config does not use process.env.${firstEnv}");
});
`;
};

// ---------- admin-route-no-auth ----------

const REQUIRE_ADMIN = `import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

// Allows the request only with "Authorization: Bearer <ADMIN_TOKEN>".
// 401 when no token is sent or none is configured (fail closed), 403 when the token is wrong.
export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const expected = process.env.ADMIN_TOKEN ?? "";
  const header = req.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
  if (!expected || !token) {
    res.status(401).json({ error: "unauthorized" });
    return;
  }
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    res.status(403).json({ error: "forbidden" });
    return;
  }
  next();
}
`;

const fixAdmin: Fixer = (dir, f) => {
  const mw = "src/middleware/requireAdmin.ts";
  write(dir, mw, REQUIRE_ADMIN);
  const lines = read(dir, f.file).split("\n");
  for (const ln of f.lines) {
    lines[ln - 1] = lines[ln - 1].replace(
      /(\.(?:get|post|put|patch|delete|all)\(\s*(["'`])[^"'`]*\2\s*,\s*)/,
      "$1requireAdmin, ",
    );
  }
  write(dir, f.file, addImport(lines.join("\n"), `import { requireAdmin } from "${importPath(f.file, mw)}";`));
};

const testAdmin: TestWriter = (f, config, testFile) => {
  const path = f.meta.probePath || "/api/admin";
  return `${serverHelper(testFile, config)}
process.env.ADMIN_TOKEN = "test-admin-token";

test("GET ${path} without a token is rejected with 401", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`);
    assert.equal(res.status, 401);
  });
});

test("GET ${path} with a wrong token is rejected with 403", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer wrong-token" } });
    assert.equal(res.status, 403);
  });
});

test("GET ${path} with the admin token succeeds", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer test-admin-token" } });
    assert.equal(res.status, 200);
  });
});

test("GET ${path} fails closed when ADMIN_TOKEN is not configured", async () => {
  const saved = process.env.ADMIN_TOKEN;
  delete process.env.ADMIN_TOKEN;
  try {
    await withServer(async (base) => {
      const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer test-admin-token" } });
      assert.ok(res.status === 401 || res.status === 403, \`expected 401 or 403, got \${res.status}\`);
    });
  } finally {
    process.env.ADMIN_TOKEN = saved;
  }
});
`;
};

// ---------- insecure-cors-headers ----------

const SECURITY_HEADERS = `import type { NextFunction, Request, Response } from "express";

// Origins allowed to call the API from a browser. Comma-separated in CORS_ORIGINS.
export const allowedOrigins = (process.env.CORS_ORIGINS ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
  next();
}
`;

const fixCors: Fixer = (dir, f) => {
  const mw = "src/middleware/securityHeaders.ts";
  write(dir, mw, SECURITY_HEADERS);
  let text = read(dir, f.file)
    .replace(/\bcors\(\s*\)/, "cors({ origin: allowedOrigins })")
    .replace(/origin\s*:\s*(["'`]\*["'`]|true)\b/, "origin: allowedOrigins");
  text = text.replace(/^(\s*)(const|let)\s+(\w+)\s*=\s*express\(\s*\);?$/m, (line, indent: string, _k, name: string) =>
    `${line}\n${indent}${name}.disable("x-powered-by");\n${indent}${name}.use(securityHeaders);`,
  );
  text = addImport(text, `import { allowedOrigins, securityHeaders } from "${importPath(f.file, mw)}";`);
  write(dir, f.file, text);
};

const testCors: TestWriter = (_f, config, testFile) => `${serverHelper(testFile, config)}
test("CORS does not allow an unknown origin", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}/health\`, { headers: { Origin: "https://evil.example" } });
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  });
});

test("CORS allows the configured front-end origin", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}/health\`, { headers: { Origin: "http://localhost:5173" } });
    assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
  });
});

test("security headers are set and the framework is not advertised", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}/health\`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.match(res.headers.get("content-security-policy") ?? "", /default-src/);
    assert.match(res.headers.get("strict-transport-security") ?? "", /max-age=/);
    assert.equal(res.headers.get("x-powered-by"), null);
  });
});
`;

// ---------- sql-injection ----------

const fixSql: Fixer = (dir, f) => {
  let text = read(dir, f.file);
  const lineStart = text.split("\n").slice(0, f.line - 1).join("\n").length + (f.line > 1 ? 1 : 0);
  const open = text.indexOf("`", lineStart);
  const close = text.indexOf("`", open + 1);
  if (open < 0 || close < 0) throw new Error("could not locate the SQL template literal");
  const params: string[] = [];
  const sql = text
    .slice(open + 1, close)
    .replace(/'%\$\{([^}]+)\}%'/g, (_m, e: string) => (params.push(`\`%\${${e.trim()}}%\``), "?"))
    .replace(/'\$\{([^}]+)\}'/g, (_m, e: string) => (params.push(e.trim()), "?"))
    .replace(/\$\{([^}]+)\}/g, (_m, e: string) => (params.push(e.trim()), "?"));
  text = text.slice(0, open) + JSON.stringify(sql) + text.slice(close + 1);
  const after = text.slice(open);
  const call = after.match(/\.(all|get|run|iterate)\(\s*\)/);
  if (!call || call.index === undefined) throw new Error("could not locate the query call to bind parameters");
  const at = open + call.index;
  text = text.slice(0, at) + `.${call[1]}(${params.join(", ")})` + text.slice(at + call[0].length);
  write(dir, f.file, text);
};

const testSql: TestWriter = (f, config, testFile) => {
  const route = f.meta.route || "/";
  const param = f.meta.param || "q";
  return `${serverHelper(testFile, config)}
test("an injection payload in ?${param}= is treated as data, not SQL", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${route}?${param}=\${encodeURIComponent("' OR 1=1 --")}\`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), []);
  });
});

test("a value containing a quote does not break the query", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${route}?${param}=\${encodeURIComponent("O'Brien")}\`);
    assert.equal(res.status, 200);
  });
});
`;
};

const FIXERS: Record<RuleId, Fixer> = {
  "hardcoded-secret": fixSecret,
  "admin-route-no-auth": fixAdmin,
  "insecure-cors-headers": fixCors,
  "sql-injection": fixSql,
};

const TESTS: Record<RuleId, TestWriter> = {
  "hardcoded-secret": testSecret,
  "admin-route-no-auth": testAdmin,
  "insecure-cors-headers": testCors,
  "sql-injection": testSql,
};

// The independent oracle for Grok-written patches: only the core security property of each
// rule, so a correct fix that differs from the template in details (header values, status
// codes 401 vs 403, how config is exported) still passes.
const ORACLES: Record<RuleId, TestWriter> = {
  "hardcoded-secret": (_f, _config, _testFile) => `import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const SECRET_PATTERNS = [
${SECRET_PATTERNS.map((re) => `  ${re.toString()},`).join("\n")}
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sourceFiles(path) : [path];
  });
}

test("oracle: no hardcoded secret anywhere under src/", () => {
  for (const file of sourceFiles("src")) {
    const text = readFileSync(file, "utf8");
    for (const re of SECRET_PATTERNS) assert.ok(!re.test(text), \`\${file} still contains a hardcoded secret\`);
  }
});
`,
  "admin-route-no-auth": (f, config, testFile) => {
    const path = f.meta.probePath || "/api/admin";
    return `${serverHelper(testFile, config)}
const denied = (status: number) => status === 401 || status === 403;
process.env.ADMIN_TOKEN = "oracle-admin-token";

test("oracle: no token is denied", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`);
    assert.ok(denied(res.status), \`expected 401/403, got \${res.status}\`);
  });
});

test("oracle: a wrong token is denied", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer not-the-token" } });
    assert.ok(denied(res.status), \`expected 401/403, got \${res.status}\`);
  });
});

test("oracle: the right token is allowed", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer oracle-admin-token" } });
    assert.equal(res.status, 200);
  });
});

test("oracle: fails closed when ADMIN_TOKEN is unset", async () => {
  delete process.env.ADMIN_TOKEN;
  try {
    await withServer(async (base) => {
      const res = await fetch(\`\${base}${path}\`, { headers: { Authorization: "Bearer oracle-admin-token" } });
      assert.ok(denied(res.status), \`expected 401/403, got \${res.status}\`);
    });
  } finally {
    process.env.ADMIN_TOKEN = "oracle-admin-token";
  }
});
`;
  },
  "insecure-cors-headers": (_f, config, testFile) => `${serverHelper(testFile, config)}
test("oracle: an unknown origin is not allowed", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}/health\`, { headers: { Origin: "https://evil.example" } });
    const allowed = res.headers.get("access-control-allow-origin");
    assert.ok(allowed !== "*" && allowed !== "https://evil.example", \`origin allowed: \${allowed}\`);
  });
});

test("oracle: browsers are told not to sniff content types", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}/health\`);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  });
});
`,
  "sql-injection": (f, config, testFile) => {
    const route = f.meta.route || "/";
    const param = f.meta.param || "q";
    return `${serverHelper(testFile, config)}
test("oracle: an injection payload returns nothing extra", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${route}?${param}=\${encodeURIComponent("' OR 1=1 --")}\`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), []);
  });
});

test("oracle: a quote in the input does not break the query", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${route}?${param}=\${encodeURIComponent("O'Brien")}\`);
    assert.equal(res.status, 200);
  });
});
`;
  },
};

// A deliberately wrong patch for --sabotage: it strips comment markers and keeps the string-built
// query, and its test never sends an attack. Looks like a fix; the red step must reject it.
export function applyPlanted(dir: string, f: Finding, config: Config): void {
  if (f.ruleId !== "sql-injection") throw new Error("the planted bad patch exists for sql-injection only");
  const param = f.meta.param || "q";
  const route = f.meta.route || "/";
  const text = read(dir, f.file);
  const read1 = new RegExp(`String\\(req\\.query\\.${param}[^)]*\\)`);
  if (!read1.test(text)) throw new Error("no place to plant the bad patch");
  write(dir, f.file, text.replace(read1, (m) => `${m}.replace(/--|;/g, "")`));
  const testFile = ruleById(f.ruleId).testFile;
  write(
    dir,
    testFile,
    `${serverHelper(testFile, config)}
test("the search still answers after SQL comment markers are stripped", async () => {
  await withServer(async (base) => {
    const res = await fetch(\`\${base}${route}?${param}=\${encodeURIComponent("mug --")}\`);
    assert.equal(res.status, 200);
  });
});
`,
  );
}

export function oracleTest(f: Finding, config: Config, testFile: string): string {
  return ORACLES[f.ruleId](f, config, testFile);
}

// patchproof's reference test for a finding, written for the given path.
export function referenceTest(f: Finding, config: Config, testFile = ruleById(f.ruleId).testFile): string {
  return TESTS[f.ruleId](f, config, testFile);
}

// Writes the template fix and the reference test into a worktree.
export function applyTemplate(dir: string, f: Finding, config: Config): void {
  FIXERS[f.ruleId](dir, f, config);
  const testFile = ruleById(f.ruleId).testFile;
  write(dir, testFile, referenceTest(f, config, testFile));
}
