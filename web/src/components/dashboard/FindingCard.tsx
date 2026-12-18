import { useState } from "react"
import { CheckIcon, ChevronRightIcon, CircleAlertIcon, CircleIcon, CopyIcon, Loader2Icon, TriangleAlertIcon, XIcon } from "lucide-react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import type { ProbeResult, TestReport } from "../../../../src/types.ts"
import {
  CHECKS,
  SEVERITY_LABEL,
  SOURCE_LABEL,
  STEPS,
  isOptionalCheck,
  parseDiff,
  workingText,
  type Card as CardModel,
  type CheckState,
  type StepState,
} from "./state"

const POP = "animate-in fade-in-0 zoom-in-50 duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:zoom-in-100"
const REVEAL = "animate-in fade-in-0 slide-in-from-top-1 duration-250 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:slide-in-from-top-0"

const SEVERITY_CLASS: Record<string, string> = {
  critical: "",
  high: "text-risk bg-risk/15",
  medium: "text-warning bg-warning/15",
}

function StateIcon({ state }: { state: StepState | CheckState }) {
  if (state === "done") return <CheckIcon data-icon="inline-start" className={POP} />
  if (state === "fail") return <XIcon data-icon="inline-start" className={POP} />
  if (state === "active") return <Loader2Icon data-icon="inline-start" className="animate-spin" />
  return <CircleIcon data-icon="inline-start" />
}

function StepBadge({ state, label, title }: { state: StepState | CheckState; label: string; title?: string }) {
  const cls =
    state === "done" ? "bg-success/15 text-success" : state === "active" ? "bg-info/15 text-info" : state === "fail" ? "" : "text-muted-foreground"
  return (
    <Badge variant={state === "fail" ? "destructive" : state === "pending" ? "outline" : "secondary"} className={`transition-colors duration-200 ${cls}`} title={title}>
      <StateIcon state={state} />
      {label}
    </Badge>
  )
}

function TestBlock({ report, kind }: { report: TestReport; kind: "red" | "green" }) {
  const head =
    kind === "red"
      ? report.ok
        ? "Before the patch: the test passed, so it proves nothing"
        : `Before the patch: ${report.failed} of ${report.total} failing, as expected`
      : report.ok
        ? `After the patch: ${report.passed} of ${report.total} passing`
        : `After the patch: still ${report.failed} of ${report.total} failing`
  const good = kind === "red" ? !report.ok : report.ok
  return (
    <Alert variant={kind === "red" ? "destructive" : "default"} className={`${REVEAL} ${kind === "green" ? "text-success" : ""}`}>
      {good ? kind === "red" ? <XIcon /> : <CheckIcon /> : <CircleAlertIcon />}
      <AlertTitle>{head}</AlertTitle>
      <AlertDescription>
        <pre className="font-mono text-xs whitespace-pre-wrap">
          {(report.lines || []).map((line, i) => {
            const cls = /^\s*(✖|not ok)/.test(line) ? "text-destructive" : /^\s*(✔|ok\b)/.test(line) ? "text-success" : "text-muted-foreground"
            return (
              <span key={i} className={`block ${cls}`}>
                {line}
              </span>
            )
          })}
        </pre>
      </AlertDescription>
    </Alert>
  )
}

function ProofRow({ label, result }: { label: string; result?: ProbeResult }) {
  if (!result) {
    return (
      <div className="grid grid-cols-[auto_1fr] gap-3 rounded-md bg-muted sm:grid-cols-[8rem_1fr] px-3 py-2 text-sm text-muted-foreground">
        <span>{label}</span>
        <span>waiting for the patch…</span>
      </div>
    )
  }
  return (
    <div className={`grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-md px-3 py-2 text-sm sm:grid-cols-[8rem_9rem_1fr] sm:gap-3 ${REVEAL} ${result.exploited ? "bg-destructive/10" : "bg-success/10"}`}>
      <span className="font-medium">{label}</span>
      <span className={result.exploited ? "text-destructive" : "text-success"}>{result.exploited ? "Attack works" : "Attack blocked"}</span>
      <span className="col-span-2 min-w-0 font-mono text-xs break-words sm:col-span-1">
        <b>{result.status}</b> · {result.detail}
      </span>
    </div>
  )
}

function Rich({ text }: { text: string }) {
  return (
    <>
      {String(text)
        .split("`")
        .map((part, i) => (i % 2 ? <code key={i} className="rounded bg-muted px-1 font-mono text-[0.9em]">{part}</code> : part))}
    </>
  )
}

export { Rich }

export function FindingCard({ c, now, speed, weightsExact, className }: { c: CardModel; now: number; speed: number; weightsExact: boolean; className?: string }) {
  const f = c.finding
  const [copied, setCopied] = useState(false)
  const diff = c.cardData ? parseDiff(c.cardData.diff, c.cardData.filesChanged) : null
  const p = c.proof
  const copy = () => {
    if (!p?.command || !navigator.clipboard) return
    navigator.clipboard.writeText(p.command).then(
      () => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      },
      () => {},
    )
  }
  const status = c.attempt && c.attempt.phase === "writing" ? workingText(c, now, speed) : c.status

  return (
    <Card aria-label={f.title} className={`ring-0 ${className ?? ""}`}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
          <Badge variant={f.severity === "critical" ? "destructive" : "secondary"} className={SEVERITY_CLASS[f.severity]}>
            {SEVERITY_LABEL[f.severity] || f.severity}
          </Badge>
          {f.title}
        </CardTitle>
        <CardDescription className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{f.cwe}</Badge>
          <code className="font-mono">
            {f.file}:{f.line}
          </code>
        </CardDescription>
        <CardAction className="text-2xl font-semibold tabular-nums" title="Risk points for this finding">
          {c.cardData ? (
            <span>
              <span className="text-risk">{c.cardData.risk.before}</span> →{" "}
              <span className={c.cardData.risk.after > 0 ? "text-warning" : "text-success"}>{c.cardData.risk.after}</span>
            </span>
          ) : (
            <span className="text-risk">{weightsExact ? c.weight : ""}</span>
          )}
        </CardAction>
      </CardHeader>

      <CardContent className="flex flex-col gap-4">
        <pre className="overflow-x-auto rounded-md bg-muted px-3 py-2 font-mono text-sm">{f.snippet}</pre>
        <p className="text-sm text-muted-foreground">{f.why}</p>

        {p && p.request ? (
          <section aria-label="The attack, before and after" className="flex flex-col gap-2">
            <p className="text-sm">
              <span className="font-medium">The attack</span> {p.attack}: <code className="font-mono text-xs">{p.request}</code>
            </p>
            <ProofRow label="Before" result={p.before} />
            <ProofRow label="With the patch" result={p.after} />
            {p.command ? (
              <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <span>Try it yourself:</span>
                <code className="font-mono text-xs text-foreground">{p.command}</code>
                <Button size="xs" variant="outline" onClick={copy}>
                  <CopyIcon data-icon="inline-start" />
                  {copied ? "Copied" : "Copy command"}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}

        <Separator />

        <ol aria-label="Proof pipeline" className="flex flex-wrap items-center gap-1.5">
          {STEPS.map(([key, label]) =>
            key === "checks" ? (
              CHECKS.filter(([ck]) => !isOptionalCheck(ck) || c.checkState[ck] !== "pending").map(([ck, cl]) => (
                <li key={ck}>
                  <StepBadge state={c.checkState[ck]} label={cl} title={c.checkTitle[ck]} />
                </li>
              ))
            ) : (
              <li key={key}>
                <StepBadge state={c.steps[key]} label={label} />
              </li>
            ),
          )}
        </ol>

        <p className="text-sm" aria-live="polite">
          {c.commit ? (
            <>
              Committed <code className="font-mono font-semibold">{c.commit.sha}</code>: {c.commit.message}
            </>
          ) : (
            status
          )}
        </p>

        {c.badge || c.history.length ? (
          <div className="flex flex-col gap-2">
            {c.badge ? (
              <Badge variant="outline" className={c.badge === "grok" ? "text-info" : c.badge === "planted" ? "text-destructive" : "text-warning"}>
                {SOURCE_LABEL[c.badge]}
              </Badge>
            ) : null}
            <ul className="flex flex-col gap-1 text-sm">
              {c.history.map((a, i) => {
                const name = `${SOURCE_LABEL[a.source] || a.source}, attempt ${a.attempt}`
                if (a.state === "rejected") {
                  const why = a.reason ? a.reason.charAt(0).toUpperCase() + a.reason.slice(1) : ""
                  return (
                    <li key={i}>
                      <span className="text-destructive">{name}: rejected.</span> <span className="text-muted-foreground">{why}</span>
                    </li>
                  )
                }
                if (a.state === "accepted") {
                  const t = typeof a.ms === "number" ? ` in ${(a.ms / 1000).toFixed(1)} s` : ""
                  return (
                    <li key={i} className="text-success">
                      {name}: accepted{t}
                    </li>
                  )
                }
                return (
                  <li key={i} className="text-muted-foreground">
                    {name}: {a.state === "stopped" ? "stopped" : "working"}
                  </li>
                )
              })}
            </ul>
          </div>
        ) : null}

        {c.red ? <TestBlock report={c.red} kind="red" /> : null}
        {c.green ? <TestBlock report={c.green} kind="green" /> : null}

        {c.residualNote ? (
          <Alert className={`text-warning ${REVEAL}`}>
            <TriangleAlertIcon />
            <AlertTitle>{c.residualNote}</AlertTitle>
          </Alert>
        ) : null}

        {diff ? (
          <Collapsible>
            <CollapsibleTrigger render={<Button variant="ghost" size="sm" className="group/diff text-info" />}>
              <ChevronRightIcon data-icon="inline-start" className="transition-transform group-data-[panel-open]/diff:rotate-90" />
              {diff.summary}
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ScrollArea className="mt-2 max-h-96 rounded-md bg-muted">
                <pre className="p-3 font-mono text-xs">
                  {diff.lines.map((l, i) => (
                    <span
                      key={i}
                      className={`block ${
                        l.kind === "add"
                          ? "bg-success/10 text-success"
                          : l.kind === "del"
                            ? "bg-destructive/10 text-destructive"
                            : l.kind === "hunk"
                              ? "text-info"
                              : l.kind === "ctx"
                                ? ""
                                : "text-muted-foreground"
                      }`}
                    >
                      {l.text}
                    </span>
                  ))}
                </pre>
              </ScrollArea>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </CardContent>
    </Card>
  )
}
