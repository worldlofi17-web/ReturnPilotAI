import { Brand } from "@/components/brand";
import type { ReactNode } from "react";
import { CheckCircle2 } from "lucide-react";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="flex flex-col justify-center px-6 py-12 sm:px-12">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-10"><Brand href="/" /></div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0B1B3A]">{title}</h1>
          <p className="mt-1.5 text-sm text-slate-500">{subtitle}</p>
          <div className="mt-8">{children}</div>
        </div>
      </div>
      <div className="hidden bg-[#091012] p-12 text-white lg:flex lg:flex-col lg:justify-between">
        <p className="text-sm text-slate-300">Returns, handled in WhatsApp.</p>
        <div className="space-y-4">
          <p className="text-2xl font-semibold leading-snug">Verify the order, apply the policy, and let the merchant decide, all in one thread.</p>
          <ul className="space-y-2 text-sm text-slate-300">
            {["Checkout email and WhatsApp number verify each order", "Policy rules with the reason for every outcome", "Audit trail for every decision"].map((t) => (
              <li key={t} className="flex gap-2"><CheckCircle2 className="h-4 w-4 flex-none text-[#5eead4]" />{t}</li>
            ))}
          </ul>
        </div>
        <a href="https://zeram.online/" className="text-sm text-[#5eead4] hover:underline">A product by Zeram</a>
      </div>
    </div>
  );
}
