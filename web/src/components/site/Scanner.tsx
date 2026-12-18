import { useEffect, useRef, useState } from "react"
import { ScanSearch } from "lucide-react"

import { ENTER, stagger } from "@/components/dashboard/motion"
import { SEVERITY_LABEL } from "@/components/dashboard/state"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { RULES, redact, riskOf, ruleById, scannable } from "../../../../src/rules.ts"
import type { Finding, SourceFile } from "../../../../src/types.ts"

// Kept modest: some rule patterns slow down on very long hostile input.
const MAX_CHARS = 20_000

// Short copies of the four flaws in leaky-shop, plus the patched search for a clean result.
// They are .txt files in web/public, loaded when picked: BaseLine does not scan .txt, and keeping them out of
// the bundle keeps its scan of its own repo (built page included) at 0 findings.
// The key uses the made-up lsk_live_ prefix on purpose: it is not a real provider format.
const SAMPLES = [
  { label: "Leaked key", file: "src/config.ts", path: "scanner-samples/leaked-key.txt" },
  { label: "Open admin route", file: "src/routes/admin.ts", path: "scanner-samples/open-admin-route.txt" },
  { label: "Wildcard CORS", file: "src/app.ts", path: "scanner-samples/wildcard-cors.txt" },
  { label: "SQL injection", file: "src/routes/products.ts", path: "scanner-samples/sql-injection.txt" },
  { label: "Patched search", file: "src/routes/products.ts", path: "scanner-samples/patched-search.txt" },
]

const SEVERITY_CLASS: Record<string, string> = {
  critical: "",
  high: "text-risk bg-risk/15",
  medium: "text-warning bg-warning/15",
}

type Result = { id: number; file: string; code: string; findings: Finding[] }

function normalizePath(raw: string): string {
  return raw.trim().replace(/\\/g, "/").replace(/^(\.\/|\/)+/, "") || "src/index.ts"
}

function scanText(file: string, code: string): Finding[] {
  const src: SourceFile = { path: file, text: code, lines: code.split("\n") }
  return RULES.flatMap((r) => r.detect([src]))
}

export function Scanner() {
  const [file, setFile] = useState(SAMPLES[3].file)
  const [code, setCode] = useState("")
  const [result, setResult] = useState<Result | null>(null)
  const [sampleError, setSampleError] = useState(false)
  const latest = useRef(0)

  const loadSample = async (s: (typeof SAMPLES)[number]) => {
    const n = ++latest.current
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}${s.path}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const text = (await res.text()).slice(0, MAX_CHARS)
      if (n !== latest.current) return // a later pick won
      setFile(s.file)
      setCode(text)
      setResult(null)
      setSampleError(false)
    } catch {
      if (n === latest.current) setSampleError(true)
    }
  }

  // Start with the SQL injection sample in the box.
  useEffect(() => {
    void loadSample(SAMPLES[3])
  }, [])

  const runScan = () => {
    const path = normalizePath(file)
    const text = code.slice(0, MAX_CHARS)
    setResult({ id: (result?.id ?? 0) + 1, file: path, code: text, findings: scanText(path, text) })
  }

  const stale = result !== null && (result.code !== code || result.file !== normalizePath(file))
  const risk = result ? riskOf(result.findings) : 0

  return (
    <div className="mx-auto w-full max-w-7xl">
      <div className="mb-8 flex max-w-2xl flex-col gap-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">Try the scanner</h2>
        <p className="text-lg text-muted-foreground">
          These are the same four rules BaseLine runs, running in your browser. Paste a file or pick a sample. Nothing is sent
          anywhere.
        </p>
      </div>

      <Card className="ring-0">
        <CardContent className="grid gap-6 lg:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-col gap-2">
              <span className="text-sm text-muted-foreground">Load a sample</span>
              <div className="flex flex-wrap gap-2">
                {SAMPLES.map((s) => (
                  <Button key={s.label} type="button" variant="outline" size="sm" onClick={() => void loadSample(s)}>
                    {s.label}
                  </Button>
                ))}
              </div>
              {sampleError ? <p className="text-xs text-destructive">That sample could not be loaded. Paste code instead.</p> : null}
            </div>

            <div className="flex flex-col gap-2">
              <Label htmlFor="scanner-file">File name</Label>
              <Input
                id="scanner-file"
                value={file}
                onChange={(e) => setFile(e.target.value)}
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
                aria-describedby="scanner-file-hint"
              />
              <p id="scanner-file-hint" className="text-xs text-muted-foreground">
                The name matters: BaseLine reads code and config files (.ts, .js, .json, .env) and skips tests.
              </p>
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-2">
                <Label htmlFor="scanner-code">Code</Label>
                <span className="font-mono text-xs text-muted-foreground tabular-nums">
                  {code.length.toLocaleString("en-US")} / {MAX_CHARS.toLocaleString("en-US")}
                </span>
              </div>
              <Textarea
                id="scanner-code"
                value={code}
                onChange={(e) => setCode(e.target.value.slice(0, MAX_CHARS))}
                maxLength={MAX_CHARS}
                wrap="off"
                spellCheck={false}
                autoComplete="off"
                placeholder="Paste a file here"
                className="field-sizing-fixed h-72 resize-y font-mono text-xs md:text-xs"
              />
            </div>

            <Button type="button" onClick={runScan} disabled={!code.trim()} className="self-start">
              <ScanSearch data-icon="inline-start" aria-hidden="true" />
              Scan
            </Button>
          </div>

          <div className="flex min-w-0 flex-col gap-3" aria-live="polite">
            <CardHeader className="px-0">
              <CardTitle>Findings</CardTitle>
              <CardDescription>
                {result ? (
                  <>
                    <span className="font-mono">{result.file}</span>, {result.code.replace(/\n$/, "").split("\n").length} lines
                  </>
                ) : (
                  "Press Scan to check the code on the left."
                )}
              </CardDescription>
            </CardHeader>

            {result && stale ? (
              <p className="text-xs text-warning">The code changed since this scan. Press Scan again.</p>
            ) : null}

            {result && result.findings.length === 0 && !scannable(result.file) ? (
              <div key={result.id} className={cn("rounded-lg bg-muted p-4", ENTER)}>
                <p className="font-medium">BaseLine skips this file name</p>
                <p className="text-sm text-muted-foreground">
                  It reads code and config files and leaves tests out, so this file was not checked. Rename it, for example to src/app.ts, and scan again.
                </p>
              </div>
            ) : null}

            {result && result.findings.length === 0 && scannable(result.file) ? (
              <div key={result.id} className={cn("rounded-lg bg-success/10 p-4", ENTER)}>
                <p className="font-medium text-success">No findings</p>
                <p className="text-sm text-muted-foreground">None of the four rules matched this file.</p>
              </div>
            ) : null}

            {result && result.findings.length > 0 ? (
              <>
                <ul className="flex flex-col gap-3">
                  {result.findings.map((f, i) => {
                    const line = result.code.split("\n")[f.line - 1] ?? ""
                    return (
                      <li key={`${result.id}-${f.id}`} className={cn("flex flex-col gap-2 rounded-lg bg-muted/50 p-3", ENTER, stagger(i))}>
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge
                            variant={f.severity === "critical" ? "destructive" : "secondary"}
                            className={SEVERITY_CLASS[f.severity]}
                          >
                            {SEVERITY_LABEL[f.severity] ?? f.severity}
                          </Badge>
                          <span className="font-medium">{f.title}</span>
                          <span className="ml-auto font-mono text-xs text-risk tabular-nums">
                            +{ruleById(f.ruleId).weight} risk
                          </span>
                        </div>
                        <p className="font-mono text-xs text-muted-foreground">
                          line {f.line}
                          {f.lines.length > 1 ? ` (also ${f.lines.slice(1).join(", ")})` : ""} · {f.cwe}
                        </p>
                        <code className="block overflow-x-auto rounded-md bg-background/60 px-2 py-1.5 font-mono text-xs whitespace-pre">
                          {redact(line.trim())}
                        </code>
                        <p className="text-xs text-muted-foreground">{f.why}</p>
                      </li>
                    )
                  })}
                </ul>
                <p className="text-sm">
                  <span className="font-medium">Total risk {risk}</span>{" "}
                  <span className="text-muted-foreground">
                    from {result.findings.length} {result.findings.length === 1 ? "finding" : "findings"}
                  </span>
                </p>
              </>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
