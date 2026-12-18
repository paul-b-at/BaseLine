import { Fragment } from "react"

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"

type Tone = "red" | "green" | "amber" | "orange" | "dim" | "bold"
type Segment = string | { tone: Tone; text: string }
type Line = Segment[]

const toneClass: Record<Tone, string> = {
  red: "text-destructive",
  green: "text-success",
  amber: "text-warning",
  orange: "text-risk",
  dim: "text-muted-foreground",
  bold: "font-semibold",
}

const red = (text: string): Segment => ({ tone: "red", text })
const green = (text: string): Segment => ({ tone: "green", text })
const amber = (text: string): Segment => ({ tone: "amber", text })
const dim = (text: string): Segment => ({ tone: "dim", text })
const bold = (text: string): Segment => ({ tone: "bold", text })

type Step = {
  value: string
  name: string
  desc: string
  caption: string
  lines: Line[]
}

const steps: Step[] = [
  {
    value: "scan",
    name: "Find the flaw",
    desc: "Fixed rules, not a model's opinion, read the code and point at the exact file and line.",
    caption: "Scan of leaky-shop",
    lines: [
      [dim("$"), " node src/cli.ts scan"],
      [red("CRIT"), "  hardcoded-secret       src/config.ts:6"],
      [red("CRIT"), "  admin-route-no-auth    src/routes/admin.ts:7"],
      [amber("MED "), "  insecure-cors-headers  src/app.ts:8"],
      [red("CRIT"), "  sql-injection          src/routes/products.ts:10"],
      [bold("4 findings, risk 30")],
    ],
  },
  {
    value: "red",
    name: "Prove it with a failing test",
    desc: "A new test runs on the current code and has to fail. A test that already passes proves nothing and is thrown away.",
    caption: "The new test, on the code as it is",
    lines: [
      [dim("test/security/sql-injection.test.ts, on the original code")],
      [red("✖ search with a SQL injection payload returns an empty array")],
      [red("✖ search containing an apostrophe returns 200")],
      ["  ", dim("expected 200, got 500")],
      [red("2 failing"), ": ", dim("the flaw is real")],
    ],
  },
  {
    value: "patch",
    name: "Write the smallest patch",
    desc: "Grok writes the test and the patch in its own copy of the repository, with file tools only: no shell, no web.",
    caption: "Grok's patch, limited to the files this finding may touch",
    lines: [
      [dim("src/routes/products.ts")],
      [red("-  .prepare(`SELECT … WHERE hidden = 0 AND name LIKE '%${search}%' …`)")],
      [red("-  .all();")],
      [green('+  .prepare("SELECT … WHERE hidden = 0 AND name LIKE ? …")')],
      [green("+  .all(`%${search}%`);")],
    ],
  },
  {
    value: "green",
    name: "Run every check again",
    desc: "The same test now passes, and so do the whole suite, the type check, a rescan and a check of the rule itself.",
    caption: "The same test, and everything else",
    lines: [
      [green("✔ search with a SQL injection payload returns an empty array")],
      [green("✔ search containing an apostrophe returns 200")],
      [green("✔"), " test suite    11 passed, 0 failed"],
      [green("✔"), " type check    passed"],
      [green("✔"), " rescan        0 findings remain"],
      [green("✔"), " rule check    BaseLine's own test for this rule passed"],
    ],
  },
  {
    value: "pr",
    name: "Open the pull request",
    desc: "One commit per fix and one pull request, with the attack replayed before and after, and what is left for a person.",
    caption: "The pull request",
    lines: [
      [bold("Security: fix 4 verified findings (BaseLine)")],
      [dim("4 commits, one per fix, risk 30 → 3")],
      [],
      [dim("The attacks, replayed")],
      ["SQL injection  ", red("before: 1 hidden row came back")],
      ["               ", green("after: 0 rows came back")],
      ["Admin page     ", red("before: 200, 2 records to anyone")],
      ["               ", green("after: 401, refused")],
      [],
      [amber("Still to do (3 risk points left)")],
      ["☐ Cancel the leaked key and issue a new one"],
    ],
  },
]

function Terminal({ lines }: { lines: Line[] }) {
  return (
    <pre className="overflow-x-auto rounded-lg bg-muted p-4 font-mono text-xs leading-relaxed sm:text-sm">
      {lines.map((line, i) => (
        <Fragment key={i}>
          {line.map((segment, j) =>
            typeof segment === "string" ? (
              <Fragment key={j}>{segment}</Fragment>
            ) : (
              <span key={j} className={toneClass[segment.tone]}>
                {segment.text}
              </span>
            )
          )}
          {i < lines.length - 1 ? "\n" : null}
        </Fragment>
      ))}
    </pre>
  )
}

export function HowItWorks() {
  return (
    <section id="how" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <div className="mb-12 flex max-w-2xl flex-col gap-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">
          Five steps, every one checked
        </h2>
        <p className="text-lg text-muted-foreground">
          No step is taken on trust. A fix counts only when the checks after it
          pass.
        </p>
      </div>

      <Tabs
        defaultValue="scan"
        orientation="vertical"
        className="flex-col gap-6 lg:flex-row"
      >
        <TabsList className="w-full shrink-0 lg:w-72">
          {steps.map((step, i) => (
            <TabsTrigger key={step.value} value={step.value} className="py-1.5">
              <span className="text-muted-foreground tabular-nums">{i + 1}</span>
              {step.name}
            </TabsTrigger>
          ))}
        </TabsList>

        {steps.map((step) => (
          <TabsContent
            key={step.value}
            value={step.value}
            className="animate-in fade-in-0 slide-in-from-bottom-1 duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:slide-in-from-bottom-0"
          >
            <Card>
              <CardHeader>
                <CardTitle>{step.name}</CardTitle>
                <CardDescription>{step.desc}</CardDescription>
              </CardHeader>
              <CardContent>
                <figure className="flex flex-col gap-2">
                  <figcaption className="text-xs text-muted-foreground">
                    {step.caption}
                  </figcaption>
                  <Terminal lines={step.lines} />
                </figure>
              </CardContent>
            </Card>
          </TabsContent>
        ))}
      </Tabs>
    </section>
  )
}
