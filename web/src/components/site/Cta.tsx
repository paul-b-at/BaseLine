import { buttonVariants } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"

export function Cta() {
  return (
    <section aria-labelledby="cta-title" className="mx-auto max-w-6xl px-6 py-24">
      <Card className="py-16">
        <CardHeader className="justify-items-center gap-4 text-center">
          <CardTitle className="text-4xl font-semibold tracking-tight text-balance md:text-5xl">
            <h2 id="cta-title">Fix the flaw. Prove the fix.</h2>
          </CardTitle>
          <CardDescription className="text-lg">
            Scroll up, press Run audit, and watch each fix earn its place.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap justify-center gap-3">
          <a href="#console" className={buttonVariants({ size: "lg" })}>
            Back to the live audit
          </a>
          <a
            href="https://github.com/paul-b-at/patchproof"
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: "outline", size: "lg" })}
          >
            Read the code
          </a>
        </CardContent>
      </Card>
    </section>
  )
}
