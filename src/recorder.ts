// Records an engine run as JSONL (one EngineEvent per line) so it can be
// replayed later by src/replay.ts. Writes are synchronous on purpose: if the
// process dies mid-run, every event emitted so far is already on disk.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { EngineEvent } from "./types.ts";

export interface Recorder {
  write(e: EngineEvent): void;
  close(): Promise<void>;
}

// Starts a fresh recording at `path` (truncating any previous one) and creates
// the parent directory (e.g. runs/) if needed.
export function createRecorder(path: string): Recorder {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  let closed = false;
  return {
    write(e: EngineEvent): void {
      if (closed) return;
      try {
        appendFileSync(path, JSON.stringify(e) + "\n");
      } catch {
        // A failed recording must never break a live run.
      }
    },
    close(): Promise<void> {
      closed = true;
      return Promise.resolve();
    },
  };
}
