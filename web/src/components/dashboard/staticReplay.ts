// The public (static) build has no BaseLine server behind it, so it plays the recorded runs in
// the browser with the same timing rules as src/replay.ts: recorded gaps divided by the speed,
// each capped at 4 s, timestamps rewritten to now, run.start marked as a replay.
import type { EngineEvent } from "../../../../src/types.ts"

export const STATIC_BUILD = import.meta.env.MODE === "static"
const MAX_GAP_MS = 4000

export const recordingPath = (planted: boolean) => (planted ? "runs/demo-planted.jsonl" : "runs/demo.jsonl")

function parse(text: string): EngineEvent[] {
  const events: EngineEvent[] = []
  for (const line of text.split("\n")) {
    const t = line.trim()
    if (!t) continue
    try {
      const e = JSON.parse(t) as EngineEvent
      if (e && typeof e === "object" && typeof e.type === "string") events.push(e)
    } catch {
      // a torn last line
    }
  }
  return events
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<boolean>((resolve) => {
    if (signal.aborted) return resolve(false)
    const t = setTimeout(() => resolve(true), ms)
    signal.addEventListener("abort", () => {
      clearTimeout(t)
      resolve(false)
    }, { once: true })
  })

export async function playRecording(planted: boolean, speed: number, emit: (e: EngineEvent) => void, signal: AbortSignal): Promise<void> {
  const res = await fetch(`${import.meta.env.BASE_URL}${recordingPath(planted)}`, { cache: "no-store" })
  if (!res.ok) throw new Error(`could not load ${recordingPath(planted)} (HTTP ${res.status})`)
  const events = parse(await res.text())
  let prevTs: number | undefined
  for (const e of events) {
    if (signal.aborted) return
    if (prevTs !== undefined && typeof e.ts === "number") {
      const gap = Math.min(Math.max(0, (e.ts - prevTs) / speed), MAX_GAP_MS)
      if (gap > 0 && !(await sleep(gap, signal))) return
    }
    if (typeof e.ts === "number") prevTs = e.ts
    emit(e.type === "run.start" ? { ...e, replay: true, speed, ts: Date.now() } : { ...e, ts: Date.now() })
  }
}
