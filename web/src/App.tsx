import { Dashboard } from "@/components/dashboard/Dashboard"
import { Cta } from "@/components/site/Cta"
import { Faq } from "@/components/site/Faq"
import { GetStarted } from "@/components/site/GetStarted"
import { Hero } from "@/components/site/Hero"
import { HowItWorks } from "@/components/site/HowItWorks"
import { Safety } from "@/components/site/Safety"
import { Scanner } from "@/components/site/Scanner"
import { SiteFooter } from "@/components/site/SiteFooter"
import { SiteNav } from "@/components/site/SiteNav"
import { TooltipProvider } from "@/components/ui/tooltip"

export default function App() {
  return (
    <TooltipProvider>
      <SiteNav />
      <main id="top">
        <Hero />
        <section id="console" aria-label="Live audit" className="scroll-mt-20 px-4 pb-24">
          <Dashboard />
        </section>
        <section id="scanner" aria-label="Try the scanner" className="scroll-mt-20 px-4 pb-24">
          <Scanner />
        </section>
        <HowItWorks />
        <GetStarted />
        <Safety />
        <Faq />
        <Cta />
      </main>
      <SiteFooter />
    </TooltipProvider>
  )
}
