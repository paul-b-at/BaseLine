// Localhost-only web dashboard: serves public/ and streams engine events to the
// browser over Server-Sent Events. Runs are started from the page (live engine
// run or replay of a recording).

import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { basename, join, relative } from "node:path";
import type { Config } from "./config.ts";
import type { EngineEvent, RunSummary } from "./types.ts";
import { createRecorder } from "./recorder.ts";
import { latestRecording, replayFile } from "./replay.ts";

type Mode = "live" | "replay";

// Messages that only exist on the wire between this server and the page.
type ControlMessage =
  | { type: "reset" }
  | { type: "status"; running: boolean; mode: Mode | null };

interface RunEngine {
  on(event: "event", listener: (e: EngineEvent) => void): unknown;
  on(event: "error", listener: (err: unknown) => void): unknown;
  run(opts: { grok: boolean; pr: boolean; sabotage?: boolean }): Promise<RunSummary>;
}
type EngineCtor = new (config: Config) => RunEngine;

// The only files ever served from public/: no paths from the request reach the disk.
const STATIC: Record<string, { file: string; type: string }> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/index.html": { file: "index.html", type: "text/html; charset=utf-8" },
  "/app.js": { file: "app.js", type: "text/javascript; charset=utf-8" },
  "/style.css": { file: "style.css", type: "text/css; charset=utf-8" },
};

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cache-Control": "no-store",
};

const HEARTBEAT_MS = 15_000;
const MAX_BACKLOG = 5000;
const MAX_BODY = 16 * 1024;

export async function startDashboard(
  config: Config,
  opts: { port?: number } = {},
): Promise<{ url: string; close(): Promise<void> }> {
  const clients = new Set<ServerResponse>();
  let backlog: EngineEvent[] = [];
  let running = false;
  let mode: Mode | null = null;
  let replayAbort: AbortController | null = null;
  let port = opts.port ?? config.dashboardPort;

  const allowedHosts = () => [`127.0.0.1:${port}`, `localhost:${port}`];
  const allowedOrigins = () => allowedHosts().map((h) => `http://${h}`);

  function send(res: ServerResponse, msg: EngineEvent | ControlMessage): void {
    res.write(`data: ${JSON.stringify(msg)}\n\n`);
  }
  function broadcast(msg: EngineEvent | ControlMessage): void {
    for (const res of clients) send(res, msg);
  }
  function push(e: EngineEvent): void {
    backlog.push(e);
    if (backlog.length > MAX_BACKLOG) backlog = backlog.slice(-MAX_BACKLOG);
    broadcast(e);
  }
  let playing: string | null = null;
  function setRunning(value: boolean, m: Mode | null): void {
    running = value;
    mode = m;
    broadcast({ type: "status", running, mode });
  }

  async function runLive(grok: boolean, pr: boolean, sabotage: boolean): Promise<void> {
    const recorder = createRecorder(join(config.projectRoot, "runs", "last-live.jsonl"));
    let runId = `live-${Date.now()}`;
    let sawError = false;
    const forward = (e: EngineEvent) => {
      runId = e.runId || runId;
      if (e.type === "run.error") sawError = true;
      recorder.write(e);
      push(e);
    };
    const fail = (err: unknown) => {
      if (sawError) return;
      forward({ type: "run.error", runId, ts: Date.now(), message: errorMessage(err) });
    };
    try {
      // Imported lazily so the dashboard (and replay mode) still works if the
      // engine fails to load.
      const mod = (await import("./engine.ts")) as { Engine: EngineCtor };
      const engine = new mod.Engine(config);
      engine.on("event", forward);
      engine.on("error", fail);
      await engine.run({ grok, pr, sabotage });
    } catch (err) {
      fail(err);
    } finally {
      await recorder.close();
    }
  }

  async function runReplay(speed: number, planted: boolean): Promise<void> {
    const path = latestRecording(config.projectRoot, planted);
    playing = path; // the banner names the file that is actually being played
    replayAbort = new AbortController();
    try {
      if (!existsSync(path)) throw new Error(`No recording found at ${relative(config.projectRoot, path)}`);
      await replayFile(path, { speed }, push, replayAbort.signal);
    } catch (err) {
      push({ type: "run.error", runId: `replay-${Date.now()}`, ts: Date.now(), message: errorMessage(err) });
    } finally {
      replayAbort = null;
    }
  }

  function startRun(body: RunRequest): void {
    backlog = [];
    broadcast({ type: "reset" });
    setRunning(true, body.mode);
    const job =
      body.mode === "live"
        ? runLive(body.grok ?? config.grok.enabled, body.pr ?? false, body.sabotage ?? false)
        : runReplay(clampSpeed(body.speed), body.sabotage ?? false);
    job.finally(() => setRunning(false, body.mode));
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname;

    // Refuse anything not addressed to this local server by name (DNS rebinding).
    if (!allowedHosts().includes(req.headers.host ?? "")) {
      return json(res, 403, { error: "forbidden host" });
    }

    if (req.method === "GET" && STATIC[path]) {
      const { file, type } = STATIC[path];
      try {
        const body = await readFile(join(config.projectRoot, "public", file));
        res.writeHead(200, { "Content-Type": type });
        res.end(body);
      } catch {
        json(res, 404, { error: `public/${file} is missing` });
      }
      return;
    }

    if (req.method === "GET" && path === "/api/events") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-store",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write("retry: 1500\n\n");
      send(res, { type: "reset" });
      send(res, { type: "status", running, mode });
      for (const e of backlog) send(res, e);
      clients.add(res);
      req.on("close", () => clients.delete(res));
      return;
    }

    if (req.method === "GET" && path === "/api/state") {
      const rec = mode === "replay" && playing ? playing : latestRecording(config.projectRoot);
      return json(res, 200, {
        running,
        mode,
        productName: config.productName,
        targetName: basename(config.target),
        recording: existsSync(rec) ? relative(config.projectRoot, rec) : null,
      });
    }

    if (req.method === "POST" && path === "/api/run") {
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins().includes(origin)) {
        return json(res, 403, { error: "forbidden origin" });
      }
      let body: RunRequest;
      try {
        body = parseRunRequest(await readBody(req));
      } catch (err) {
        return json(res, 400, { error: errorMessage(err) });
      }
      if (running) return json(res, 409, { error: "a run is already in progress", mode });
      startRun(body);
      return json(res, 202, { ok: true, mode: body.mode });
    }

    if (path === "/api/run" || path === "/api/events" || path === "/api/state" || STATIC[path]) {
      return json(res, 405, { error: "method not allowed" });
    }
    json(res, 404, { error: "not found" });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) json(res, 500, { error: errorMessage(err) });
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  port = (server.address() as AddressInfo).port;

  const heartbeat = setInterval(() => {
    for (const res of clients) res.write(": heartbeat\n\n");
  }, HEARTBEAT_MS);
  heartbeat.unref();

  return {
    url: `http://127.0.0.1:${port}/`,
    close(): Promise<void> {
      clearInterval(heartbeat);
      replayAbort?.abort();
      for (const res of clients) res.end();
      clients.clear();
      return new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

interface RunRequest {
  mode: Mode;
  grok?: boolean;
  pr?: boolean;
  sabotage?: boolean;
  speed?: number;
}

function parseRunRequest(raw: string): RunRequest {
  let data: unknown;
  try {
    data = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    throw new Error("body must be JSON");
  }
  if (!data || typeof data !== "object") throw new Error("body must be a JSON object");
  const o = data as Record<string, unknown>;
  if (o.mode !== "live" && o.mode !== "replay") throw new Error('mode must be "live" or "replay"');
  const out: RunRequest = { mode: o.mode };
  if (typeof o.grok === "boolean") out.grok = o.grok;
  if (typeof o.pr === "boolean") out.pr = o.pr;
  if (typeof o.sabotage === "boolean") out.sabotage = o.sabotage;
  if (typeof o.speed === "number" && Number.isFinite(o.speed)) out.speed = o.speed;
  return out;
}

function clampSpeed(speed: number | undefined): number {
  if (speed === undefined || !(speed > 0)) return 1;
  return Math.min(Math.max(speed, 0.25), 50);
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
