import { useEffect, useRef, useState } from "react"

// Shared motion vocabulary: strong ease-out, short durations, nothing moves under reduced motion.
export const ENTER =
  "animate-in fade-in-0 slide-in-from-bottom-2 duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] [animation-fill-mode:backwards] motion-reduce:slide-in-from-bottom-0"

// Non-uniform stagger for cards that arrive together (the four findings after a scan).
const STAGGER = ["[animation-delay:0ms]", "[animation-delay:60ms]", "[animation-delay:110ms]", "[animation-delay:150ms]", "[animation-delay:180ms]"]
export const stagger = (i: number) => STAGGER[Math.min(i, STAGGER.length - 1)]

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

// A number that counts to its new value (the risk score dropping), starting from whatever is
// on screen right now, so a new target mid-count continues smoothly.
export function useCountTo(target: number | null, ms = 450): number | null {
  const [shown, setShown] = useState(target)
  const shownRef = useRef(target)
  useEffect(() => {
    if (target === null || shownRef.current === null || reducedMotion()) {
      shownRef.current = target
      setShown(target)
      return
    }
    const from = shownRef.current
    if (from === target) return
    const start = performance.now()
    let raf = 0
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / ms)
      const eased = 1 - Math.pow(1 - p, 3)
      const v = Math.round(from + (target - from) * eased)
      shownRef.current = v
      setShown(v)
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [target, ms])
  return shown
}
