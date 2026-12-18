import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export interface Config {
  productName: string;
  target: string; // absolute path of the repository to audit
  // module/factory: where tests can import the app factory from. localUrl: where the target's
  // own start command serves it, used only in the copyable commands of the evidence.
  app: { module: string; factory: string; localUrl?: string };
  commands: { testSuite: string; testFile: string; typecheck: string };
  grok: { enabled: boolean; timeoutMs: number; retries: number; maxTurns: number; model?: string; reasoningEffort?: string };
  branchPrefix: string;
  dashboardPort: number;
  projectRoot: string; // absolute path of patchproof itself
}

export function loadConfig(overrides: { target?: string } = {}): Config {
  const file = resolve(PROJECT_ROOT, "patchproof.config.json");
  const raw = JSON.parse(readFileSync(file, "utf8")) as Omit<Config, "projectRoot">;
  const target = overrides.target
    ? resolve(process.cwd(), overrides.target)
    : resolve(PROJECT_ROOT, raw.target);
  return { ...raw, target, projectRoot: PROJECT_ROOT };
}
