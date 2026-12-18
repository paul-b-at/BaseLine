import { spawn } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
  ms: number;
  timedOut: boolean;
}

export interface RunOptions {
  cwd: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  input?: string;
}

// Process groups of every running child, so Ctrl+C can stop them all.
const live = new Set<number>();

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // already gone
  }
}

export function killAllChildren(): void {
  for (const pid of live) killGroup(pid, "SIGKILL");
  live.clear();
}

// Runs a command without a shell, in its own process group. On timeout the group gets
// SIGTERM (lets an agent cancel cleanly), then SIGKILL two seconds later.
export function run(cmd: string, args: string[], opts: RunOptions): Promise<RunResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const pid = child.pid;
    if (pid) live.add(pid);
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    if (opts.timeoutMs && pid) {
      timer = setTimeout(() => {
        timedOut = true;
        killGroup(pid, "SIGTERM");
        killTimer = setTimeout(() => killGroup(pid, "SIGKILL"), 2000);
      }, opts.timeoutMs);
    }
    const done = (code: number, extraErr = "") => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      if (pid) live.delete(pid);
      resolve({ code, stdout, stderr: stderr + extraErr, ms: Date.now() - started, timedOut });
    };
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err) => done(127, String(err)));
    child.on("close", (code) => {
      // Make sure nothing in the group outlives a finished step.
      if (pid && timedOut) killGroup(pid, "SIGKILL");
      done(code ?? 1);
    });
    if (opts.input !== undefined) child.stdin.end(opts.input);
    else child.stdin.end();
  });
}

// Splits a configured command string like "npm test" into argv. No shell, no quoting rules.
export function splitCommand(command: string): [string, string[]] {
  const parts = command.trim().split(/\s+/);
  return [parts[0], parts.slice(1)];
}

export function tail(text: string, maxLines = 40): string {
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-maxLines).join("\n");
}
