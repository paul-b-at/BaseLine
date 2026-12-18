import { ShieldCheck } from "lucide-react"

import { Separator } from "@/components/ui/separator"

type FooterLink = { href: string; label: string; external?: boolean }

const columns: { title: string; links: FooterLink[] }[] = [
  {
    title: "Project",
    links: [
      {
        href: "https://github.com/paul-b-at/patchproof",
        label: "patchproof on GitHub",
        external: true,
      },
      {
        href: "https://github.com/paul-b-at/leaky-shop",
        label: "leaky-shop, the demo target",
        external: true,
      },
      {
        href: "https://github.com/paul-b-at/leaky-shop/pull/5",
        label: "Example pull request",
        external: true,
      },
    ],
  },
  {
    title: "This page",
    links: [
      { href: "#console", label: "Live audit" },
      { href: "#how", label: "How it works" },
      { href: "#safety", label: "Safety" },
      { href: "#faq", label: "FAQ" },
    ],
  },
]

export function SiteFooter() {
  return (
    <footer>
      <Separator />
      <div className="mx-auto grid max-w-6xl gap-10 px-6 py-12 md:grid-cols-4">
        <div className="flex flex-col gap-3 md:col-span-2">
          <a href="#top" className="flex items-center gap-2 font-semibold">
            <ShieldCheck className="size-5" aria-hidden="true" />
            patchproof
          </a>
          <p className="max-w-sm text-sm text-muted-foreground">
            A defensive security agent, built in one day for a hackathon. It
            runs on your computer and changes only repositories you own.
          </p>
        </div>

        {columns.map((column) => (
          <div key={column.title} className="flex flex-col gap-3">
            <h3 className="text-sm font-medium">{column.title}</h3>
            <ul className="flex flex-col gap-2">
              {column.links.map((link) => (
                <li key={link.href}>
                  <a
                    href={link.href}
                    className="text-sm text-muted-foreground hover:text-foreground"
                    {...(link.external
                      ? { target: "_blank", rel: "noopener noreferrer" }
                      : {})}
                  >
                    {link.label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </footer>
  )
}
