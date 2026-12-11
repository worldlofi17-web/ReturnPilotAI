import { Brand } from "@/components/brand";
import type { ReactNode } from "react";

export function AuthShell({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center bg-[#f3f8f5] px-4 py-10 sm:px-6"
      style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: "2rem 1rem", background: "#f3f8f5" }}>
      <section className="w-full max-w-md rounded-2xl border border-[#d6e5dc] bg-white p-6 shadow-sm sm:p-9"
        style={{ width: "100%", maxWidth: "28rem" }}>
        <Brand href="/" />
        <h1 className="mt-8 text-3xl font-semibold tracking-tight text-[#112922]">{title}</h1>
        <p className="mt-2 text-sm text-slate-600">{subtitle}</p>
        <div className="mt-6">{children}</div>
      </section>
    </main>
  );
}
