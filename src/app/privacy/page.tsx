import Link from "next/link";

export const metadata = { title: "Privacy Policy" };

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-3xl px-6 py-16 text-slate-700">
      <Link href="/" className="text-sm text-indigo-700 hover:underline">← Back to ReturnPilot AI</Link>
      <h1 className="mt-6 text-3xl font-semibold tracking-tight text-[#0B1B3A]">Privacy Policy</h1>
      <p className="mt-2 text-sm text-slate-500">Template for review by your legal counsel before launch. Last updated: 2026.</p>
      <div className="prose prose-slate mt-8 max-w-none space-y-5 text-sm leading-relaxed">
        <h2 className="text-lg font-semibold text-[#0B1B3A]">What we collect</h2>
        <p>Merchant account data (name, work email, store name, hashed password). Shopify store data you authorise (products, orders, customer name, email and phone, fulfilment dates) with the minimum scopes required. WhatsApp messages and photos sent by your customers to your connected number.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">How we use it</h2>
        <p>To verify orders, evaluate your return policy, create return requests, notify you and your customers, and produce analytics for your store. We do not sell personal data.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Security</h2>
        <p>Access tokens are encrypted at rest. Customer evidence is stored privately and served only through short-lived signed links. Merchant data access is scoped to the signed-in workspace.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Retention and deletion</h2>
        <p>You may disconnect Shopify or WhatsApp at any time, which removes stored credentials. Contact us to delete your workspace and associated records.</p>
        <h2 className="text-lg font-semibold text-[#0B1B3A]">Contact</h2>
        <p><a className="underline" href="mailto:zeram.alerts@gmail.com">zeram.alerts@gmail.com</a></p>
      </div>
    </main>
  );
}
