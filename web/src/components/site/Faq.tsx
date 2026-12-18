import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"

const faqs: { q: string; a: string }[] = [
  {
    q: "What kinds of flaw does it find?",
    a: "Four today, in Node and TypeScript web apps: a secret written into the code, admin routes anyone can call, a wildcard CORS policy without security headers, and SQL built from user input. Each has a fixed detection rule, a built-in fix and its own test.",
  },
  {
    q: "What happens when Grok gets a fix wrong?",
    a: "The checks reject it and say why, and patchproof uses its built-in fix for that rule instead. In the recorded run, Grok's test for the secret fix was broken, so that one came from the built-in fix.",
  },
  {
    q: "Can it push to my main branch?",
    a: "No. Fixes go to a new branch and one pull request, only on repositories owned by the signed-in GitHub user. Merging is up to you.",
  },
  {
    q: "Why does the risk stop at 3 instead of 0?",
    a: "Removing a key from the code does not cancel it: it is still in the git history. patchproof cannot check that you cancelled it, so it keeps those 3 points and lists the steps to close them.",
  },
  {
    q: "Does it attack websites or other people's code?",
    a: "No. It works only on a local copy of a repository you own. The attack replay starts the app on 127.0.0.1 and sends one request to it.",
  },
  {
    q: "Can I watch it without a network connection?",
    a: "Yes. Replay plays back a recorded live run, step by step. It needs no network and changes nothing.",
  },
]

export function Faq() {
  return (
    <section id="faq" className="mx-auto max-w-6xl scroll-mt-20 px-6 py-24">
      <div className="mb-12 flex max-w-2xl flex-col gap-3">
        <h2 className="text-3xl font-semibold tracking-tight md:text-4xl">
          Questions
        </h2>
        <p className="text-lg text-muted-foreground">
          Straight answers about what patchproof does and does not do.
        </p>
      </div>

      <Accordion className="max-w-3xl">
        {faqs.map((faq) => (
          <AccordionItem key={faq.q} value={faq.q}>
            <AccordionTrigger>{faq.q}</AccordionTrigger>
            <AccordionContent>
              <p className="text-muted-foreground">{faq.a}</p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </section>
  )
}
