import Link from "next/link";
import { ArrowDown, ArrowRight, Check, ClipboardCheck, MessageCircle, ShieldCheck, ShoppingBag } from "lucide-react";
import { Brand } from "@/components/brand";

const steps = [
  { icon: ShoppingBag, title: "Connect your Shopify store", description: "Sync your catalog and orders, then link your WhatsApp Business number." },
  { icon: ShieldCheck, title: "Set your return policy", description: "Choose the return window, exclusions, and when customers need to upload a photo." },
  { icon: ClipboardCheck, title: "Review requests in one inbox", description: "See the verified order, item, reason, evidence, and policy checks before deciding." },
];

export default function LandingPage() {
  return (
    <div className="min-h-screen bg-[#091012] text-[#effaf6]">
      <header className="border-b border-white/10">
        <div className="mx-auto flex h-[76px] max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
          <Brand href="/" dark />
          <Link href="/login" className="rounded-lg border border-white/15 px-4 py-2.5 text-sm font-medium hover:border-[#5eead4]">
            Sign in
          </Link>
        </div>
      </header>

      <main>
        <section className="relative overflow-hidden border-b border-white/10">
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_85%_20%,#15392f_0%,transparent_56%)]" />
          <div className="relative mx-auto grid max-w-6xl items-center gap-10 px-5 py-14 sm:px-8 lg:grid-cols-[1fr_460px] lg:gap-14 lg:py-24">
            <div>
              <p className="flex items-center gap-2 text-sm font-medium text-[#5eead4]"><MessageCircle aria-hidden="true" className="h-4 w-4" /> Shopify returns on WhatsApp</p>
              <h1 className="mt-5 max-w-2xl text-balance text-[clamp(2.65rem,6.1vw,5.35rem)] leading-[0.98] font-semibold tracking-[-0.065em]">
                Returns start in WhatsApp. <span className="text-[#5eead4]">You decide.</span>
              </h1>
              <p className="mt-6 max-w-[34rem] text-pretty text-base leading-relaxed text-[#b7ccc4] sm:text-lg">
                Let customers pick their order and share what went wrong. Review verified requests against your Shopify return policy in one inbox.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-3">
                <a href="mailto:zeram.alerts@gmail.com?subject=ReturnPilot%20demo" className="inline-flex items-center gap-2.5 rounded-lg bg-[#5eead4] px-5 py-3 text-sm font-semibold text-[#061311] hover:bg-[#7af0de]">
                  Request a demo <ArrowRight aria-hidden="true" className="h-4 w-4" />
                </a>
                <a href="#workflow" className="inline-flex items-center gap-2 rounded-lg border border-white/15 px-5 py-3 text-sm font-medium hover:border-[#5eead4]">
                  How it works <ArrowDown aria-hidden="true" className="h-4 w-4" />
                </a>
              </div>
            </div>

            <figure className="rounded-2xl border border-[#305045] bg-[#0f1a18] p-3 shadow-[0_24px_90px_#00140b] sm:p-4">
              <figcaption className="flex items-center justify-between gap-2 px-2 pb-4 pt-1 text-xs font-medium text-[#b7ccc4]">
                <span className="flex items-center gap-2"><MessageCircle aria-hidden="true" className="h-4 w-4 text-[#5eead4]" /> Customer on WhatsApp</span>
                <span>Example</span>
              </figcaption>
              <div className="space-y-3 rounded-xl border border-white/10 bg-[#0b1413] p-4">
                <p className="ml-auto w-fit rounded-xl rounded-tr-sm bg-[#174739] px-3 py-2 text-sm">I want to return an item</p>
                <div className="max-w-[88%] rounded-xl rounded-tl-sm border border-white/10 bg-[#172521] px-3.5 py-3">
                  <p className="text-xs text-[#b7ccc4]">Order #1024</p>
                  <p className="mt-1 text-sm font-medium">Linen Shirt / Medium</p>
                  <p className="mt-3 border-t border-white/10 pt-2.5 text-sm font-medium text-[#5eead4]">Choose order</p>
                </div>
              </div>
              <div className="mt-3 rounded-xl bg-[#e9f6ef] p-4 text-[#0d2820]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold">Return request RET-104</p>
                  <span className="rounded-full bg-[#d2eade] px-2.5 py-1 text-xs font-medium">Pending review</span>
                </div>
                <p className="mt-2 flex items-center gap-1.5 text-xs text-[#33544a]"><Check aria-hidden="true" className="h-3.5 w-3.5" /> Checkout verified <span aria-hidden="true">/</span> Reason: Wrong size</p>
              </div>
            </figure>
          </div>
        </section>

        <section id="workflow" className="mx-auto max-w-6xl scroll-mt-6 px-5 py-14 sm:px-8 sm:py-20">
          <h2 className="text-3xl font-semibold tracking-tight sm:text-4xl">From setup to your first return</h2>
          <ol className="mt-8 grid gap-3 md:grid-cols-3">
            {steps.map(({ icon: Icon, title, description }) => (
              <li key={title} className="rounded-xl border border-white/10 bg-[#111a1b] p-5">
                <Icon aria-hidden="true" className="h-5 w-5 text-[#5eead4]" />
                <h3 className="mt-4 font-semibold">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-[#b7ccc4]">{description}</p>
              </li>
            ))}
          </ol>
          <Link href="/register" className="mt-8 inline-flex items-center gap-2 text-sm font-semibold text-[#5eead4] hover:underline">
            Create a workspace <ArrowRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </section>
      </main>

      <footer className="border-t border-white/10">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4 px-5 py-6 text-sm text-[#b7ccc4] sm:px-8">
          <a className="hover:text-white" href="https://zeram.online/">A product by Zeram</a>
          <div className="flex gap-5"><Link href="/privacy" className="hover:text-white">Privacy</Link><Link href="/terms" className="hover:text-white">Terms</Link></div>
        </div>
      </footer>
    </div>
  );
}

