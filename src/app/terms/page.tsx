import Link from "next/link";

export const metadata = { title: "Terms and Conditions" };

export default function TermsPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-slate-700">
      <Link href="/" className="text-sm text-indigo-700 hover:underline">← Back to ReturnPilot AI</Link>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight text-[#0B1B3A]">Terms and Conditions</h1>
      <p className="mt-2 text-sm text-slate-500">Template for review by your legal counsel before launch. Last updated: 2026.</p>
      <div className="mt-8 space-y-5 text-sm leading-relaxed">
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Service</h2>
        <p>ReturnPilot AI helps merchants manage return requests received through WhatsApp and linked to Shopify orders. The merchant remains responsible for its return policy, refunds, and customer communications.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">AI assistance</h2>
        <p>AI-generated messages may contain errors. Return eligibility is determined by the merchant&apos;s configured policy rules, and every approval or rejection is made by a merchant user.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Third-party platforms</h2>
        <p>Use of Shopify, Meta WhatsApp Business Platform and Google Gemini is subject to their respective terms. You must have the necessary permissions and customer opt-ins.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Acceptable use</h2>
        <p>Do not use the service for unsolicited messaging, unlawful purposes, or to bypass platform policies.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Liability</h2>
        <p>The service is provided as is. To the extent permitted by law, liability is limited to fees paid in the preceding three months.</p>
      </div>
    </main>
  );
}
