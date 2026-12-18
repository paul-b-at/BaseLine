// Shareable links: a URL presets the run options (mode, replay speed, planted patch).
// A link never starts a run; the visitor still presses Run audit.

export type LinkMode = "live" | "replay"

export interface LinkOptions {
  mode: LinkMode
  speed: string
  planted: boolean
}

const KEYS = ["mode", "speed", "planted"] as const

/** Reads the options a link presets. Invalid or missing values are left out. */
export function readLink(search: string, speeds: readonly string[]): Partial<LinkOptions> {
  const q = new URLSearchParams(search)
  const out: Partial<LinkOptions> = {}
  const mode = q.get("mode")
  if (mode === "live" || mode === "replay") out.mode = mode
  const speed = q.get("speed")
  if (speed !== null && speeds.includes(speed)) out.speed = speed
  if (q.get("planted") === "1") out.planted = true
  return out
}

/**
 * The query string for these options: only the values that differ from the defaults
 * (live mode, speed 1, no planted patch). Other parameters in `search` are kept.
 * `writeMode` is false where the mode cannot change (the public build is always replay).
 */
export function linkSearch(search: string, o: LinkOptions, writeMode: boolean): string {
  const q = new URLSearchParams(search)
  for (const k of KEYS) q.delete(k)
  if (writeMode && o.mode === "replay") q.set("mode", "replay")
  if (o.mode === "replay" && o.speed !== "1") q.set("speed", o.speed)
  if (o.planted) q.set("planted", "1")
  const s = q.toString()
  return s ? `?${s}` : ""
}
