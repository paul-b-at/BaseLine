import type { ReactNode } from "react"

import { Badge } from "@/components/ui/badge"
import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

function Code({ children }: { children: ReactNode }) {
  return (
    <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs text-foreground">
      {children}
    </code>
  )
}

const items: { title: string; body: ReactNode }[] = [
  {
    title: "Point it at your repository",
    body: (
      <>
        One line in <Code>patchproof.config.json</Code>. It must be a
        repository you own; patchproof checks with GitHub.
      </>
    ),
  },
  {
    title: "Press Run audit",
    body: (
      <>
        Or run <Code>node src/cli.ts fix</Code>. The four fixes run side by
        side, each in its own copy of the code.
      </>
    ),
  },
  {
    title: "Review and merge",
    body: (
      <>
        The pull request carries every test result and diff. You decide;
        patchproof never pushes to main.
      </>
    ),
  },
]

export function GetStarted() {
  return (
    <section id="start" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <div className="mb-12 flex max-w-2xl flex-col gap-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">
          From repository to pull request
        </h2>
        <p className="text-lg text-muted-foreground">
          Under a minute with Grok writing the fixes, a few seconds with the
          built-in ones.
        </p>
      </div>

      <ol className="grid gap-4 md:grid-cols-3">
        {items.map((item, i) => (
          <li key={item.title}>
            <Card className="h-full">
              <CardHeader className="gap-2">
                <Badge variant="secondary">{i + 1}</Badge>
                <CardTitle>
                  <h3>{item.title}</h3>
                </CardTitle>
                <CardDescription>{item.body}</CardDescription>
              </CardHeader>
            </Card>
          </li>
        ))}
      </ol>
    </section>
  )
}
