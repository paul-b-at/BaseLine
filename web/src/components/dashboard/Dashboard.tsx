import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import { CheckIcon, ChevronDownIcon, CircleCheckIcon, CircleXIcon, ExternalLinkIcon, LinkIcon, PlayIcon, RadioIcon, TriangleAlertIcon, WifiOffIcon } from "lucide-react"

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { EngineEvent } from "../../../../src/types.ts"
import { FindingCard, Rich } from "./FindingCard"
import { ENTER, stagger, useCountTo } from "./motion"
import { linkSearch, readLink } from "./shareLink"
import { STATIC_BUILD, playRecording, recordingPath } from "./staticReplay"
import { GOAL_SECONDS, allCards, applyEvent, elapsedSeconds, newRun, riskLabel, riskTone, segment, type Run } from "./state"

type Mode = "live" | "replay"
type ServerMessage = EngineEvent | { type: "reset" } | { type: "status"; running: boolean }

const SPEEDS = ["1", "2", "4", "10"]

export function Dashboard() {
  const runRef = useRef<Run>(newRun())
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [running, setRunning] = useState(false)
  const [connLost, setConnLost] = useState(false)
  const [names, setNames] = useState({ product: "BaseLine", target: STATIC_BUILD ? "leaky-shop" : "the target repo" })
  const [recording, setRecording] = useState<string | null>(STATIC_BUILD ? recordingPath(false) : null)
  // A shared link presets the options below (it wins over localStorage); it never starts a run.
  const [linked] = useState(() => readLink(location.search, SPEEDS))
  const [mode, setMode] = useState<Mode>(() =>
    STATIC_BUILD ? "replay" : (linked.mode ?? (localStorage.getItem("baseline.mode") === "replay" ? "replay" : "live")),
  )
  const [grok, setGrok] = useState(true)
  const [pr, setPr] = useState(true)
  const [sabotage, setSabotage] = useState(linked.planted ?? false)
  const [speed, setSpeed] = useState(linked.speed ?? "1")
  const [starting, setStarting] = useState(false)
  const [todoOpen, setTodoOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const runningRef = useRef(false)
  const playback = useRef<AbortController | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const run = runRef.current

  const refreshState = useCallback(async () => {
    try {
      const res = await fetch("/api/state", { cache: "no-store" })
      const s = (await res.json()) as { productName: string; targetName: string; recording: string | null }
      setNames({ product: s.productName, target: s.targetName })
      document.title = `${s.productName}: ${s.targetName}`
      setRecording(s.recording)
    } catch {
      // The connection alert already tells the user the server is unreachable.
    }
  }, [])

  // Server-sent events: the engine's stream, plus reset and status messages.
  useEffect(() => {
    let source: EventSource | null = null
    let retry: ReturnType<typeof setTimeout> | undefined
    const handle = (msg: ServerMessage) => {
      if (msg.type === "reset") {
        runRef.current = newRun(runningRef.current)
        setTodoOpen(false)
      } else if (msg.type === "status") {
        runningRef.current = !!msg.running
        setRunning(!!msg.running)
        const r = runRef.current
        if (!msg.running && r.startTs && !r.endTs) r.endTs = Date.now()
      } else {
        applyEvent(runRef.current, msg)
        if (msg.type === "run.start" && msg.replay) void refreshState()
      }
      bump()
    }
    const connect = () => {
      source?.close()
      source = new EventSource("/api/events")
      source.onopen = () => setConnLost(false)
      source.onmessage = (m) => {
        let msg: ServerMessage
        try {
          msg = JSON.parse(m.data) as ServerMessage
        } catch {
          return
        }
        if (!msg || typeof msg.type !== "string") return
        try {
          handle(msg)
        } catch (err) {
          console.error("BaseLine: could not render event", msg, err)
        }
      }
      source.onerror = () => {
        setConnLost(true)
        if (source && source.readyState === EventSource.CLOSED) {
          clearTimeout(retry)
          retry = setTimeout(connect, 2000)
        }
      }
    }
    const timer = setInterval(() => setNow(Date.now()), 100)
    if (!STATIC_BUILD) {
      void refreshState()
      connect()
    }
    return () => {
      playback.current?.abort()
      source?.close()
      clearTimeout(retry)
      clearInterval(timer)
    }
  }, [refreshState])

  const chooseMode = (m: Mode) => {
    setMode(m)
    localStorage.setItem("baseline.mode", m)
  }

  // Keep the address bar in step with the options, so it is always a shareable link.
  useEffect(() => {
    const search = linkSearch(location.search, { mode, speed, planted: sabotage }, !STATIC_BUILD)
    if (search !== location.search) history.replaceState(history.state, "", `${location.pathname}${search}${location.hash}`)
  }, [mode, speed, sabotage])

  useEffect(() => () => clearTimeout(copiedTimer.current), [])

  const copyLink = async () => {
    const url = `${location.origin}${location.pathname}${linkSearch(location.search, { mode, speed, planted: sabotage }, !STATIC_BUILD)}#console`
    try {
      if (!navigator.clipboard) throw new Error("no clipboard")
      await navigator.clipboard.writeText(url)
      setCopied(true)
      clearTimeout(copiedTimer.current)
      copiedTimer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      run.status = `Your browser blocked copying. Copy this link instead: ${url}`
      bump()
    }
  }

  // Public build: play the recording in the browser instead of asking a server.
  const playInBrowser = async () => {
    const ctrl = new AbortController()
    playback.current = ctrl
    runRef.current = newRun(true)
    runningRef.current = true
    setRunning(true)
    setTodoOpen(false)
    setRecording(recordingPath(sabotage))
    bump()
    try {
      await playRecording(sabotage, Number(speed) || 1, (e) => {
        applyEvent(runRef.current, e)
        bump()
      }, ctrl.signal)
    } catch (err) {
      runRef.current.error = err instanceof Error ? err.message : String(err)
      runRef.current.status = "The recording could not be played."
    } finally {
      runningRef.current = false
      setRunning(false)
      const r = runRef.current
      if (r.startTs && !r.endTs) r.endTs = Date.now()
      bump()
    }
  }

  const startRun = async (forceMode?: Mode) => {
    if (running) return
    if (STATIC_BUILD) return playInBrowser()
    const m = forceMode ?? mode
    const body = m === "live" ? { mode: m, grok, pr, sabotage } : { mode: m, speed: Number(speed) || 1, sabotage }
    setStarting(true)
    try {
      const res = await fetch("/api/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      if (res.status === 409) run.status = "A run is already in progress. Wait for it to finish."
      else if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string }
        run.status = `Could not start the run: ${data.error || `HTTP ${res.status}`}`
      }
    } catch {
      run.status = "Could not reach the dashboard server."
    } finally {
      setStarting(false)
      bump()
    }
  }

  const replayInstead = () => {
    chooseMode("replay")
    void startRun("replay")
  }

  const cards = allCards(run)
  const elapsed = elapsedSeconds(run, now)
  const tone = riskTone(run)
  const finalChecks = run.final
    ? [
        { ok: run.final.suite.ok, label: run.final.suite.ok ? "Whole suite green" : "Suite failing", detail: run.final.suite.summary },
        { ok: run.final.typecheck.ok, label: run.final.typecheck.ok ? "Typecheck clean" : "Typecheck errors", detail: run.final.typecheck.summary },
        {
          ok: run.final.remainingFindings === 0,
          label: `Remaining findings: ${run.final.remainingFindings}`,
          detail: `Risk ${run.riskBefore ?? "?"} → ${run.final.riskAfter}`,
        },
      ]
    : []
  const prUrl = run.pr ? String(run.pr.url || "") : ""
  const prSafe = /^https:\/\/[^\s]+$/.test(prUrl)
  const todo = run.todo && run.todo.items.length ? run.todo : null
  const disabled = running || starting
  const riskShown = useCountTo(run.riskNow)

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      <Card className="ring-0">
        <CardHeader>
          <CardTitle className="text-xl font-normal text-muted-foreground">
            Auditing <strong className="font-semibold text-foreground">{names.target}</strong>
            {run.branch}
          </CardTitle>
          <CardDescription>
            {STATIC_BUILD
              ? "This public copy plays real recorded runs of BaseLine, in your browser. Live runs need the BaseLine server on a laptop signed in to GitHub."
              : "Live runs change a fix branch and open a pull request. Replays change nothing."}
          </CardDescription>
          <CardAction className="text-right">
            <p className={`text-4xl font-semibold tabular-nums transition-colors duration-200 ${elapsed > GOAL_SECONDS ? "text-destructive" : ""}`}>
              {elapsed.toFixed(1)}
              <span className="text-lg text-muted-foreground"> s</span>
            </p>
            <p className="text-sm text-muted-foreground">
              {run.replay && run.speed !== 1 ? `replay at ${run.speed}× · ` : ""}goal: under {GOAL_SECONDS} s
            </p>
          </CardAction>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-wrap items-center gap-x-5 gap-y-3"
            onSubmit={(ev) => {
              ev.preventDefault()
              void startRun()
            }}
          >
            <ToggleGroup
              variant="outline"
              value={[mode]}
              onValueChange={(v: string[]) => {
                const next = v[0]
                if (next === "live" || next === "replay") chooseMode(next)
              }}
              disabled={disabled}
              aria-label="Run mode"
            >
              <ToggleGroupItem value="live" disabled={STATIC_BUILD} title={STATIC_BUILD ? "Live runs need the BaseLine server on a laptop signed in to GitHub" : undefined}>
                <RadioIcon data-icon="inline-start" />
                Live
              </ToggleGroupItem>
              <ToggleGroupItem value="replay">
                <PlayIcon data-icon="inline-start" />
                Replay
              </ToggleGroupItem>
            </ToggleGroup>

            {mode === "live" ? (
              <>
                <Label>
                  <Checkbox checked={grok} onCheckedChange={(v: boolean) => setGrok(v)} disabled={disabled} />
                  Grok
                </Label>
                <Label>
                  <Checkbox checked={pr} onCheckedChange={(v: boolean) => setPr(v)} disabled={disabled} />
                  Open PR
                </Label>
              </>
            ) : (
              <Label>
                Speed
                <Select value={speed} onValueChange={(v) => setSpeed(String(v ?? "1"))} disabled={disabled}>
                  <SelectTrigger size="sm" aria-label="Replay speed">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SPEEDS.map((s) => (
                      <SelectItem key={s} value={s}>
                        {s}×
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Label>
            )}

            <Tooltip>
              <TooltipTrigger render={<Label />}>
                <Checkbox checked={sabotage} onCheckedChange={(v: boolean) => setSabotage(v)} disabled={disabled} />
                Plant a bad patch
              </TooltipTrigger>
              <TooltipContent>
                First tries one deliberately wrong SQL patch, so you can watch the checks reject it. In Replay, plays the recording of such a run.
              </TooltipContent>
            </Tooltip>

            <div className="ml-auto flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => void copyLink()} title="Copy a link that presets these options">
                <LinkIcon data-icon="inline-start" />
                <span aria-live="polite">{copied ? "Link copied" : "Copy link"}</span>
              </Button>
              <Button type="submit" size="lg" disabled={disabled}>
                {running ? "Running…" : "Run audit"}
              </Button>
            </div>
          </form>
        </CardContent>
        <CardFooter>
          <p className="text-base" aria-live="polite">
            {run.status}
          </p>
        </CardFooter>
      </Card>

      {connLost ? (
        <Alert variant="destructive" className={ENTER}>
          <WifiOffIcon />
          <AlertTitle>Lost the connection to the dashboard server. Reconnecting…</AlertTitle>
        </Alert>
      ) : null}

      {run.replay ? (
        <Alert className={`text-warning ${ENTER}`}>
          <PlayIcon />
          <AlertTitle>Replay: a recorded run</AlertTitle>
          <AlertDescription>
            {recording ? `Played back from ${recording}. Nothing is being changed right now.` : "This is a playback of an earlier run, not a live one."}
          </AlertDescription>
        </Alert>
      ) : null}

      {run.error ? (
        <Alert variant="destructive" className={ENTER}>
          <TriangleAlertIcon />
          <AlertTitle>The run stopped with an error</AlertTitle>
          <AlertDescription>
            <pre className="font-mono text-xs whitespace-pre-wrap">{run.error}</pre>
            {!run.replay && recording ? <p className="mt-2">A recording of an earlier live run. It needs no network and changes nothing.</p> : null}
          </AlertDescription>
          {!run.replay && recording ? (
            <AlertAction>
              <Button size="sm" onClick={replayInstead}>
                Play the recorded run instead
              </Button>
            </AlertAction>
          ) : null}
        </Alert>
      ) : null}

      {!run.started && !cards.length ? (
        <Card className={`bg-muted/40 ring-0 ${ENTER}`}>
          <CardContent className="flex flex-col gap-3 text-muted-foreground">
            <p className="text-lg text-foreground">
              Press <strong>Run audit</strong> to {STATIC_BUILD ? "play a real recorded run on" : "scan"} {names.target}.
            </p>
            <p>
              For every flaw it finds, BaseLine writes a test that fails on the current code, applies a minimal patch, shows the same test passing,
              re-runs the whole suite, the type check and the scanner, then commits the fix and opens a pull request.
            </p>
          </CardContent>
        </Card>
      ) : null}

      {run.riskBefore !== null ? (
        <div className="grid gap-6 lg:grid-cols-[minmax(18rem,1fr)_2fr]">
          <Card aria-label="Risk" className={`ring-0 ${ENTER}`}>
            <CardHeader>
              <CardDescription>Risk points</CardDescription>
            </CardHeader>
            <CardContent>
              <p className="flex items-baseline gap-3 font-semibold tabular-nums">
                <span className="text-5xl text-muted-foreground">{run.riskBefore}</span>
                <span className="text-3xl text-muted-foreground" aria-hidden="true">
                  →
                </span>
                <span
                  className={`text-7xl transition-colors duration-300 ${tone === "settled" ? "text-success" : tone === "dropping" ? "text-warning" : tone === "hot" ? "text-risk" : ""}`}
                >
                  {riskShown ?? "–"}
                </span>
              </p>
              <p className="mt-3 text-sm text-muted-foreground">{riskLabel(run)}</p>
            </CardContent>
          </Card>
          <Card aria-label="Risk by finding" className={`ring-0 ${ENTER} [animation-delay:60ms]`}>
            <CardHeader>
              <CardDescription>By finding</CardDescription>
            </CardHeader>
            <CardContent className="grid content-center gap-5 sm:grid-cols-2">
              {cards.map((c) => {
                const s = segment(run, c)
                return (
                  <Progress
                    key={c.finding.id}
                    value={s.fixedPct}
                    className={s.residual ? "[&_[data-slot=progress-indicator]]:bg-warning" : "[&_[data-slot=progress-indicator]]:bg-success"}
                  >
                    <span
                      className={`flex items-center gap-1.5 text-sm font-medium transition-colors duration-300 ${s.committed ? (s.residual ? "text-warning" : "text-success") : "text-risk"}`}
                    >
                      {s.committed ? <CheckIcon className="size-4 animate-in fade-in-0 zoom-in-75 duration-200 motion-reduce:zoom-in-100" /> : null}
                      {s.label}
                    </span>
                  </Progress>
                )
              })}
            </CardContent>
          </Card>
        </div>
      ) : null}

      {run.final || run.pr || run.prSkipped ? (
        <Card className={`ring-0 ${ENTER}`}>
          <CardHeader>
            <CardDescription>Final checks on the combined branch</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center justify-between gap-6">
            <ul className="flex flex-col gap-2">
              {finalChecks.map((c, i) => (
                <li key={c.label} className={`flex flex-wrap items-center gap-3 ${ENTER} ${stagger(i)}`}>
                  {c.ok ? <CircleCheckIcon className="size-5 text-success" /> : <CircleXIcon className="size-5 text-destructive" />}
                  <span className="text-lg font-medium">{c.label}</span>
                  <span className="font-mono text-sm text-muted-foreground">{c.detail}</span>
                </li>
              ))}
            </ul>
            {run.pr ? (
              prSafe ? (
                <a
                  href={prUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ size: "lg", className: `h-auto flex-col items-start gap-0.5 py-3 ${ENTER} [animation-delay:180ms]` })}
                >
                  <span className="flex items-center gap-2 text-lg font-semibold">
                    Open pull request #{run.pr.number}
                    <ExternalLinkIcon className="size-4" />
                  </span>
                  <span className="font-mono text-xs opacity-80">{prUrl.replace(/^https:\/\//, "")}</span>
                </a>
              ) : (
                <span>Open pull request #{run.pr.number}</span>
              )
            ) : run.prSkipped ? (
              <p className="text-muted-foreground">No pull request opened: {run.prSkipped}</p>
            ) : !run.endTs ? (
              <p className="text-muted-foreground">Pushing the branch and opening the pull request…</p>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      {todo ? (
        <Collapsible open={todoOpen} onOpenChange={setTodoOpen}>
          <Card className={`ring-0 ${ENTER}`}>
            <CardHeader>
              <CardTitle className="text-lg text-warning">
                Still to do{todo.riskLeft > 0 ? `: ${todo.riskLeft} risk point${todo.riskLeft === 1 ? "" : "s"} left` : ""}
              </CardTitle>
              <CardDescription className="flex flex-wrap gap-2">
                {todo.items.map((item, i) => (
                  <Badge key={item.id} variant="outline" className="h-auto max-w-full text-left whitespace-normal">
                    {i + 1}. {item.title}
                  </Badge>
                ))}
              </CardDescription>
              <CardAction>
                <CollapsibleTrigger render={<Button variant="outline" className="text-warning" />}>
                  {todoOpen ? "Hide the steps" : "Show the steps"}
                  <ChevronDownIcon
                    data-icon="inline-end"
                    className={`transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] ${todoOpen ? "rotate-180" : ""}`}
                  />
                </CollapsibleTrigger>
              </CardAction>
            </CardHeader>
            <CollapsibleContent>
              <CardContent className="flex flex-col gap-6">
                <p className="text-sm text-muted-foreground">These steps need a person. BaseLine cannot do them for you.</p>
                <ol className="flex flex-col gap-6">
                  {todo.items.map((item) => (
                    <li key={item.id} className="flex flex-col gap-2">
                      <h3 className="flex flex-wrap items-center gap-2 font-medium">
                        {item.title}
                        {item.risk ? (
                          <Badge variant="secondary" className="bg-warning/15 text-warning">
                            {item.risk} risk point{item.risk === 1 ? "" : "s"}
                          </Badge>
                        ) : null}
                      </h3>
                      <p className="text-sm text-muted-foreground">
                        <Rich text={item.why} />
                      </p>
                      <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
                        {(item.steps || []).map((s, i) => (
                          <li key={i}>
                            {s.optional ? (
                              <Badge variant="outline" className="mr-1">
                                Optional
                              </Badge>
                            ) : null}
                            <Rich text={s.text} />
                            {s.command ? <pre className="mt-1 overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-xs">{s.command}</pre> : null}
                            {s.note ? <p className="mt-1 text-warning">{s.note}</p> : null}
                          </li>
                        ))}
                      </ol>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      ) : null}

      <section aria-label="Findings" className="grid gap-6 lg:grid-cols-2">
        {cards.map((c, i) => (
          <FindingCard key={c.finding.id} c={c} now={now} speed={run.speed} weightsExact={run.weightsExact} className={`${ENTER} ${stagger(i)}`} />
        ))}
      </section>
    </div>
  )
}
