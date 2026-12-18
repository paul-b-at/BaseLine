// Plays back a JSONL recording made by src/recorder.ts with its original
// timing, as the offline fallback for the live demo.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { EngineEvent } from "./types.ts";

const MAX_GAP_MS = 4000; // a slow step in the recording must not stall the demo

// runs/demo.jsonl (a recording you chose to keep) wins over the bundled sample.
// `planted` asks for the recording of a --sabotage run, if one was kept.
export function latestRecording(projectRoot: string, planted = false): string {
  const withPlanted = join(projectRoot, "runs", "demo-planted.jsonl");
  if (planted && existsSync(withPlanted)) return withPlanted;
  const demo = join(projectRoot, "runs", "demo.jsonl");
  return existsSync(demo) ? demo : join(projectRoot, "runs", "sample.jsonl");
}

export function parseRecording(text: string): EngineEvent[] {
  const events: EngineEvent[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const e = JSON.parse(trimmed) as EngineEvent;
      if (e && typeof e === "object" && typeof e.type === "string") events.push(e);
    } catch {
      // Skip a torn line (e.g. the last line of a recording that was cut off).
    }
  }
  return events;
}

// Re-emits every event of the recording at `path`. Gaps between events are the
// recorded gaps divided by `speed` (default 1), each capped at 4 s. Timestamps
// are rewritten to the moment of re-emission so elapsed-time displays work, and
// every run.start is marked `replay: true` so the UI can say it is a recording.
// Resolves early, without throwing, when `signal` aborts.
export async function replayFile(
  path: string,
  opts: { speed?: number },
  emit: (e: EngineEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const events = parseRecording(await readFile(path, "utf8"));
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1;
  let prevTs: number | undefined;
  for (const e of events) {
    if (signal?.aborted) return;
    if (prevTs !== undefined && typeof e.ts === "number") {
      const gap = Math.min(Math.max(0, (e.ts - prevTs) / speed), MAX_GAP_MS);
      if (gap > 0) {
        try {
          await sleep(gap, undefined, { signal });
        } catch {
          return; // aborted
        }
      }
    }
    if (typeof e.ts === "number") prevTs = e.ts;
    const out: EngineEvent = e.type === "run.start" ? { ...e, replay: true, speed, ts: Date.now() } : { ...e, ts: Date.now() };
    emit(out);
  }
}
