import { useCallback, useEffect, useReducer, useRef, useState } from "react"
import { CheckIcon, ChevronDownIcon, CircleCheckIcon, CircleXIcon, ExternalLinkIcon, PlayIcon, RadioIcon, TriangleAlertIcon, WifiOffIcon } from "lucide-react"

import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { EngineEvent } from "../../../../src/types.ts"
import { FindingCard, Rich } from "./FindingCard"
import { GOAL_SECONDS, allCards, applyEvent, elapsedSeconds, newRun, riskLabel, riskTone, segment, type Run } from "./state"

type Mode = "live" | "replay"
type ServerMessage = EngineEvent | { type: "reset" } | { type: "status"; running: boolean }

const SPEEDS = ["1", "2", "4", "10"]

export function Dashboard() {
  const runRef = useRef<Run>(newRun())
  const [, bump] = useReducer((n: number) => n + 1, 0)
  const [running, setRunning] = useState(false)
  const [connLost, setConnLost] = useState(false)
  const [names, setNames] = useState({ product: "patchproof", target: "the target repo" })
  const [recording, setRecording] = useState<string | null>(null)
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem("patchproof.mode") === "replay" ? "replay" : "live"))
  const [grok, setGrok] = useState(true)
  const [pr, setPr] = useState(true)
  const [sabotage, setSabotage] = useState(false)
  const [speed, setSpeed] = useState("1")
  const [starting, setStarting] = useState(false)
  const [todoOpen, setTodoOpen] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const runningRef = useRef(false)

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
          console.error("patchproof: could not render event", msg, err)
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
    void refreshState()
    connect()
    const timer = setInterval(() => setNow(Date.now()), 100)
    return () => {
      source?.close()
      clearTimeout(retry)
      clearInterval(timer)
    }
  }, [refreshState])

  const chooseMode = (m: Mode) => {
    setMode(m)
    localStorage.setItem("patchproof.mode", m)
  }

  const startRun = async (forceMode?: Mode) => {
    if (running) return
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
  const finalBad = finalChecks.some((c) => !c.ok)
  const prUrl = run.pr ? String(run.pr.url || "") : ""
  const prSafe = /^https:\/\/[^\s]+$/.test(prUrl)
  const todo = run.todo && run.todo.items.length ? run.todo : null
  const disabled = running || starting

  return (
    <Card className="mx-auto w-full max-w-7xl">
      <CardHeader className="gap-4">
        <CardTitle className="text-2xl">{names.product}</CardTitle>
        <CardDescription className="text-base">
          Auditing <strong className="text-foreground">{names.target}</strong>
          {run.branch}
        </CardDescription>
        <CardAction className="text-right">
          <p className={`text-4xl font-semibold tabular-nums ${elapsed > GOAL_SECONDS ? "text-destructive" : ""}`}>
            {elapsed.toFixed(1)}
            <span className="text-lg text-muted-foreground"> s</span>
          </p>
          <p className="text-sm text-muted-foreground">
            {run.replay && run.speed !== 1 ? `replay at ${run.speed}× · ` : ""}goal: under {GOAL_SECONDS} s
          </p>
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-6">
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
            <ToggleGroupItem value="live">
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

          <Button type="submit" size="lg" className="ml-auto" disabled={disabled}>
            {running ? "Running…" : "Run audit"}
          </Button>
        </form>

        {connLost ? (
          <Alert variant="destructive">
            <WifiOffIcon />
            <AlertTitle>Lost the connection to the dashboard server. Reconnecting…</AlertTitle>
          </Alert>
        ) : null}

        {run.replay ? (
          <Alert className="text-warning">
            <PlayIcon />
            <AlertTitle>Replay: a recorded run</AlertTitle>
            <AlertDescription>
              {recording ? `Played back from ${recording}. Nothing is being changed right now.` : "This is a playback of an earlier run, not a live one."}
            </AlertDescription>
          </Alert>
        ) : null}

        <section aria-label="Risk" className="grid gap-6 lg:grid-cols-[minmax(16rem,1fr)_2fr]">
          <div>
            <p className="flex items-baseline gap-3 font-semibold tabular-nums">
              <span className="text-5xl text-muted-foreground">{run.riskBefore ?? "–"}</span>
              <span className="text-3xl text-muted-foreground" aria-hidden="true">
                →
              </span>
              <span className={`text-7xl ${tone === "settled" ? "text-success" : tone === "dropping" ? "text-warning" : tone === "hot" ? "text-risk" : ""}`}>
                {run.riskNow ?? "–"}
              </span>
            </p>
            <p className="mt-2 text-sm text-muted-foreground">{riskLabel(run)}</p>
          </div>
          <div className="grid content-center gap-4 sm:grid-cols-2" role="img" aria-label="Risk by finding">
            {cards.map((c) => {
              const s = segment(run, c)
              return (
                <Progress
                  key={c.finding.id}
                  value={s.fixedPct}
                  className={s.residual ? "[&_[data-slot=progress-indicator]]:bg-warning" : "[&_[data-slot=progress-indicator]]:bg-success"}
                >
                  <span className={`flex items-center gap-1.5 text-sm font-medium ${s.committed ? (s.residual ? "text-warning" : "text-success") : "text-risk"}`}>
                    {s.committed ? <CheckIcon className="size-4" /> : null}
                    {s.label}
                  </span>
                </Progress>
              )
            })}
          </div>
        </section>

        <p className="border-l-2 border-info pl-3 text-base" aria-live="polite">
          {run.status}
        </p>

        {run.error ? (
          <Alert variant="destructive">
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

        {run.final || run.pr || run.prSkipped ? (
          <Card className={finalBad ? "ring-destructive/50" : "ring-success/40"}>
            <CardContent className="flex flex-wrap items-center justify-between gap-6">
              <ul className="flex flex-col gap-2">
                {finalChecks.map((c) => (
                  <li key={c.label} className="flex flex-wrap items-center gap-3">
                    {c.ok ? <CircleCheckIcon className="size-5 text-success" /> : <CircleXIcon className="size-5 text-destructive" />}
                    <span className="text-lg font-medium">{c.label}</span>
                    <span className="font-mono text-sm text-muted-foreground">{c.detail}</span>
                  </li>
                ))}
              </ul>
              {run.pr ? (
                prSafe ? (
                  <a href={prUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ size: "lg", className: "h-auto flex-col items-start gap-0.5 py-3" })}>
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
            <Card className="ring-warning/50">
              <CardHeader>
                <CardTitle className="text-lg text-warning">
                  Still to do{todo.riskLeft > 0 ? `: ${todo.riskLeft} risk point${todo.riskLeft === 1 ? "" : "s"} left` : ""}
                </CardTitle>
                <CardDescription className="flex flex-wrap gap-2">
                  {todo.items.map((item, i) => (
                    <Badge key={item.id} variant="outline">
                      {i + 1}. {item.title}
                    </Badge>
                  ))}
                </CardDescription>
                <CardAction>
                  <CollapsibleTrigger render={<Button variant="outline" className="text-warning" />}>
                    {todoOpen ? "Hide the steps" : "Show the steps"}
                    <ChevronDownIcon data-icon="inline-end" className={todoOpen ? "rotate-180" : ""} />
                  </CollapsibleTrigger>
                </CardAction>
              </CardHeader>
              <CollapsibleContent>
                <CardContent className="flex flex-col gap-6">
                  <p className="text-sm text-muted-foreground">These steps need a person. patchproof cannot do them for you.</p>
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

        {!run.started && !cards.length ? (
          <Card className="bg-muted/40">
            <CardContent className="flex flex-col gap-3 text-muted-foreground">
              <p className="text-foreground">
                Press <strong>Run audit</strong> to scan {names.target}.
              </p>
              <p>
                For every flaw it finds, patchproof writes a test that fails on the current code, applies a minimal patch, shows the same test passing,
                re-runs the whole suite, the type check and the scanner, then commits the fix and opens a pull request.
              </p>
            </CardContent>
          </Card>
        ) : null}

        {cards.length ? <Separator /> : null}

        <section aria-label="Findings" className="grid gap-6 lg:grid-cols-2">
          {cards.map((c) => (
            <FindingCard key={c.finding.id} c={c} now={now} speed={run.speed} weightsExact={run.weightsExact} />
          ))}
        </section>
      </CardContent>
    </Card>
  )
}
