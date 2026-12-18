// Pre-demo checklist: everything a live run needs, checked without changing anything.
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { run } from "./exec.ts";
import { currentBranch, git, headSha, isDirty } from "./git.ts";
import { githubInfo } from "./github.ts";
import { latestRecording } from "./replay.ts";
import { riskOf, scan } from "./rules.ts";
import { fixBranchPrefixes, type Config } from "./config.ts";

export interface Check {
  name: string;
  level: "ok" | "warn" | "fail";
  detail: string;
  fix?: string; // what to do about it
}

const ok = (name: string, detail: string): Check => ({ name, level: "ok", detail });
const warn = (name: string, detail: string, fix?: string): Check => ({ name, level: "warn", detail, fix });
const fail = (name: string, detail: string, fix?: string): Check => ({ name, level: "fail", detail, fix });

async function guard(name: string, fn: () => Promise<Check | Check[]>): Promise<Check[]> {
  try {
    const r = await fn();
    return Array.isArray(r) ? r : [r];
  } catch (err) {
    return [fail(name, err instanceof Error ? err.message : String(err))];
  }
}

// `ask` sends Grok one tiny prompt to prove the sign-in works end to end (a few seconds).
export async function doctor(config: Config, opts: { ask: boolean }): Promise<Check[]> {
  const repo = config.target;
  const prefixes = fixBranchPrefixes(config).map((p) => `${p}-`);

  const node = (): Check => {
    const major = Number(process.versions.node.split(".")[0]);
    return major >= 24 ? ok("Node", `v${process.versions.node}`) : fail("Node", `v${process.versions.node}`, "Node 24 or newer runs the .ts files directly");
  };

  const target = () =>
    guard("Target repo", async () => {
      if (!existsSync(join(repo, ".git"))) return fail("Target repo", `${repo} is not a git repository`, "set \"target\" in baseline.config.json");
      const out: Check[] = [];
      const [dirty, branch, found] = await Promise.all([isDirty(repo), currentBranch(repo), scan(repo)]);
      out.push(dirty ? fail("Target repo", "has uncommitted changes", "commit or stash them: a run refuses a dirty repo") : ok("Target repo", `clean, on ${branch}`));
      out.push(
        existsSync(join(repo, "node_modules"))
          ? ok("Target dependencies", "node_modules is installed")
          : fail("Target dependencies", "node_modules is missing", "run npm install in the target"),
      );
      const n = found.findings.length;
      out.push(
        n > 0
          ? ok("Flaws to find", `${n} finding${n === 1 ? "" : "s"}, risk ${riskOf(found.findings)}`)
          : warn("Flaws to find", "the scan finds nothing", "the demo needs the unfixed code on the default branch"),
      );
      const local = (await git(repo, ["branch", "--list", ...prefixes.map((p) => `${p}*`), "--format=%(refname:short)"])).stdout.split("\n").filter(Boolean);
      if (local.length > 1) out.push(warn("Old fix branches", `${local.length} local fix branches`, "node src/cli.ts reset"));
      return out;
    });

  const github = () =>
    guard("GitHub", async () => {
      const gh = await githubInfo(repo);
      const out: Check[] = [];
      out.push(
        gh.owner === gh.viewer
          ? ok("GitHub sign-in", `signed in as ${gh.viewer}, who owns ${gh.nameWithOwner}`)
          : fail("GitHub sign-in", `${gh.nameWithOwner} belongs to ${gh.owner}, but gh is signed in as ${gh.viewer}`, "BaseLine only works on your own repositories"),
      );
      const url = `https://github.com/${gh.nameWithOwner}.git`;
      const remote = await run("git", ["ls-remote", "--heads", url], { cwd: repo, timeoutMs: 15_000 });
      if (remote.code !== 0) {
        out.push(fail("GitHub reachable", remote.timedOut ? "no answer within 15 s" : remote.stderr.trim().split("\n")[0], "check the network; Replay works offline"));
        return out;
      }
      out.push(ok("GitHub reachable", `answered in ${(remote.ms / 1000).toFixed(1)} s`));
      const heads = remote.stdout.split("\n").filter(Boolean).map((l) => l.split("\t"));
      const main = heads.find(([, ref]) => ref === `refs/heads/${gh.defaultBranch}`)?.[0];
      const head = await headSha(repo);
      if (main && !main.startsWith(head) && !head.startsWith(main.slice(0, head.length))) {
        out.push(warn("Target in sync", `local ${gh.defaultBranch} differs from GitHub`, "a run with a PR audits GitHub's copy; pull or push first"));
      }
      const prs = await run("gh", ["pr", "list", "--repo", gh.nameWithOwner, "--state", "open", "--json", "number,headRefName"], { cwd: repo, timeoutMs: 20_000 });
      if (prs.code === 0) {
        const open = (JSON.parse(prs.stdout) as { number: number; headRefName: string }[]).filter((p) => prefixes.some((pre) => p.headRefName.startsWith(pre)));
        out.push(
          open.length
            ? warn("Open BaseLine PRs", open.map((p) => `#${p.number}`).join(", "), "node src/cli.ts reset closes them for a clean demo")
            : ok("Open BaseLine PRs", "none"),
        );
      }
      return out;
    });

  const grok = () =>
    guard("Grok Build", async () => {
      if (!config.grok.enabled) return warn("Grok Build", "disabled in baseline.config.json", "template fixes only");
      // A new, empty, private folder: nothing for the agent to read while it answers.
      const cwd = mkdtempSync(join(tmpdir(), "baseline-doctor-"));
      try {
        return await askGrok(cwd);
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    });

  const askGrok = async (cwd: string): Promise<Check> => {
    const about = await run("grok", ["about"], { cwd, timeoutMs: 15_000 });
    if (about.code !== 0) return fail("Grok Build", "the grok command did not run", "install Grok Build, then grok login; --no-grok uses templates");
    const version = about.stdout.match(/CLI Version\s+(\S+)/)?.[1] ?? "unknown version";
    if (!/User Email\s+\S+@/.test(about.stdout)) return fail("Grok Build", `${version}, not signed in`, "grok login");
    if (!opts.ask) return ok("Grok Build", `${version}, signed in (not asked a question: --quick)`);
    const args = [
      "-p",
      "Reply with the single word READY.",
      "--cwd",
      cwd,
      "--tools",
      "Read",
      "--disallowed-tools",
      "CallMcpTool,GetMcpTools,FetchMcpResource,ListMcpResources",
      "--disable-web-search",
      "--no-memory",
      "--no-subagents",
      "--no-plan",
      "--max-turns",
      "1",
      "--output-format",
      "plain",
    ];
    if (config.grok.model) args.push("--model", config.grok.model);
    if (config.grok.reasoningEffort) args.push("--reasoning-effort", config.grok.reasoningEffort);
    const env = { ...process.env };
    delete env.GROK_AGENT;
    const r = await run("grok", args, { cwd, timeoutMs: 45_000, env });
    if (r.timedOut) return fail("Grok Build", `${version}: no answer within 45 s`, "check the network; --no-grok uses templates");
    if (r.code !== 0) return fail("Grok Build", `${version}: exited with code ${r.code}`, "grok login; --no-grok uses templates");
    return ok("Grok Build", `${version}, ${config.grok.model ?? "default model"} answered in ${(r.ms / 1000).toFixed(1)} s`);
  };

  const fallback = (): Check => {
    const path = latestRecording(config.projectRoot);
    return existsSync(path)
      ? ok("Replay fallback", `${relative(config.projectRoot, path)} is ready`)
      : warn("Replay fallback", "no recording found", "node src/cli.ts fix --record runs/demo.jsonl");
  };

  const dashboard = async (): Promise<Check> => {
    const url = `http://127.0.0.1:${config.dashboardPort}`;
    try {
      const res = await fetch(`${url}/api/state`, { signal: AbortSignal.timeout(2_000) });
      const state = (await res.json()) as { running?: boolean };
      return ok("Dashboard", `${url} is up${state.running ? " (a run is in progress)" : ""}`);
    } catch {
      return warn("Dashboard", "not running", "node src/cli.ts serve");
    }
  };

  const groups = await Promise.all([target(), github(), grok(), dashboard()]);
  return [node(), ...groups[0], ...groups[1], ...groups[2], fallback(), groups[3]];
}
