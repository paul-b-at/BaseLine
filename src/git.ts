import { existsSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { run, type RunResult } from "./exec.ts";


export async function git(cwd: string, args: string[], timeoutMs = 30_000): Promise<RunResult> {
  return run("git", args, { cwd, timeoutMs });
}

export async function gitOk(cwd: string, args: string[]): Promise<string> {
  const r = await git(cwd, args);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export async function listFiles(cwd: string): Promise<string[]> {
  const out = await gitOk(cwd, ["ls-files", "--cached", "--others", "--exclude-standard"]);
  return out
    .split("\n")
    .map((s) => s.trim())
    .filter((s) => s && s !== "node_modules" && !s.startsWith("node_modules/"));
}

export async function headSha(cwd: string): Promise<string> {
  return gitOk(cwd, ["rev-parse", "HEAD"]);
}

export async function currentBranch(cwd: string): Promise<string> {
  const r = await git(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return r.stdout.trim() || "HEAD";
}

export async function isDirty(cwd: string): Promise<boolean> {
  return (await gitOk(cwd, ["status", "--porcelain"])).length > 0;
}

export async function statusSnapshot(cwd: string): Promise<string> {
  return (await git(cwd, ["status", "--porcelain"])).stdout;
}

// A worktree at `base` with its own copy of node_modules (an APFS clone on macOS, so it is
// instant): nothing written in one worktree can reach the real repo or another worktree.
export async function addWorktree(repo: string, dir: string, base: string, branch?: string): Promise<void> {
  const args = branch
    ? ["worktree", "add", "-q", "-b", branch, dir, base]
    : ["worktree", "add", "-q", "--detach", dir, base];
  await gitOk(repo, args);
  const src = join(repo, "node_modules");
  const dst = join(dir, "node_modules");
  if (!existsSync(src) || existsSync(dst)) return;
  const cloned = await run("cp", ["-cR", src, dst], { cwd: repo, timeoutMs: 60_000 });
  if (cloned.code !== 0) {
    const copied = await run("cp", ["-R", src, dst], { cwd: repo, timeoutMs: 120_000 });
    if (copied.code !== 0) symlinkSync(src, dst, "dir");
  }
}

export async function removeWorktree(repo: string, dir: string): Promise<void> {
  await git(repo, ["worktree", "remove", "--force", "--force", dir]);
  if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
  await git(repo, ["worktree", "prune"]);
}

// Throws away every change in a worktree, ignored files included, keeping node_modules.
export async function resetWorktree(dir: string): Promise<void> {
  await gitOk(dir, ["reset", "-q", "--hard"]);
  await gitOk(dir, ["clean", "-fdqx", "-e", "node_modules"]);
}

export async function stageAll(dir: string): Promise<void> {
  await gitOk(dir, ["add", "-A"]);
  // In case the target repo doesn't gitignore node_modules: never stage our private copy.
  await gitOk(dir, ["rm", "-r", "-q", "--cached", "--ignore-unmatch", "--", "node_modules"]);
}

// --no-renames: a delete plus a similar new file must show up as two paths, or the
// allowlist could miss the deleted one.
export async function stagedFiles(dir: string): Promise<string[]> {
  const out = await gitOk(dir, ["diff", "--cached", "--no-renames", "--name-only"]);
  return out.split("\n").filter(Boolean);
}

export async function stagedDiff(dir: string): Promise<string> {
  const r = await git(dir, ["diff", "--cached", "--no-renames", "--no-color"]);
  return r.stdout;
}

export async function applyPatch(dir: string, patch: string): Promise<RunResult> {
  return run("git", ["apply", "--index", "--whitespace=nowarn", "-"], { cwd: dir, input: patch, timeoutMs: 30_000 });
}

export async function commit(dir: string, message: string): Promise<string> {
  await gitOk(dir, ["commit", "-q", "-m", message]);
  return gitOk(dir, ["rev-parse", "--short", "HEAD"]);
}
