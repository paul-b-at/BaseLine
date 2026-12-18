import { buttonVariants } from "@/components/ui/button"

export function Hero() {
  return (
    <header className="mx-auto flex max-w-4xl flex-col items-center gap-6 px-6 py-24 text-center md:py-32">
      <h1 className="text-5xl font-semibold tracking-tight text-balance md:text-7xl">
        Fix the flaw. Prove the fix.
      </h1>
      <p className="max-w-2xl text-lg text-balance text-muted-foreground">
        patchproof finds security flaws in a repository you own, writes a test
        that fails on each one, patches the code until that test passes, and
        opens a pull request with the evidence.
      </p>
      <div className="flex flex-wrap justify-center gap-3">
        <a href="#console" className={buttonVariants({ size: "lg" })}>
          Watch a live audit
        </a>
        <a
          href="https://github.com/paul-b-at/leaky-shop/pull/5"
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ variant: "outline", size: "lg" })}
        >
          See a real pull request
        </a>
      </div>
    </header>
  )
}
