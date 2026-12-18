import {
  Contrast,
  Crosshair,
  Fence,
  ListChecks,
  Lock,
  SquareCheck,
  type LucideIcon,
} from "lucide-react"

import {
  Card,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

const items: { icon: LucideIcon; title: string; body: string }[] = [
  {
    icon: SquareCheck,
    title: "Tests decide, not a model",
    body: "A fix is accepted only when the tests, the type check and the scanner agree. Grok's word counts for nothing.",
  },
  {
    icon: Contrast,
    title: "Red before green",
    body: "Every new test must fail on the original code first. That is what proves it tests the flaw.",
  },
  {
    icon: Fence,
    title: "Only the files it may touch",
    body: "Each finding has a short list of files. A patch that changes anything else is thrown away.",
  },
  {
    icon: Lock,
    title: "A model on a short leash",
    body: "Grok gets five file tools, no shell, no web search and no memory, and a hard time limit.",
  },
  {
    icon: Crosshair,
    title: "The attack, replayed",
    body: "One real request against the original app and the patched one, on this computer only. Never on a live site.",
  },
  {
    icon: ListChecks,
    title: "Honest about what is left",
    body: "A leaked key stays in git history after the fix. patchproof says so, keeps the risk at 3 and lists the steps.",
  },
]

export function Safety() {
  return (
    <section id="safety" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <div className="mb-12 flex max-w-2xl flex-col gap-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">
          Built not to make things worse
        </h2>
        <p className="text-lg text-muted-foreground">
          A security tool that writes code needs limits of its own. These are
          enforced in code, on every run.
        </p>
      </div>

      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {items.map(({ icon: Icon, title, body }) => (
          <li key={title}>
            <Card className="h-full">
              <CardHeader className="gap-2">
                <Icon className="size-5 text-primary" aria-hidden="true" />
                <CardTitle>
                  <h3>{title}</h3>
                </CardTitle>
                <CardDescription>{body}</CardDescription>
              </CardHeader>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  )
}
