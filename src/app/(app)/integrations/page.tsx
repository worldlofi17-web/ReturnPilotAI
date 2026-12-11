import Link from "next/link";
import { Badge, buttonClass, Card, CardHeader, PageHeader } from "@/components/ui";
import { requireTenant, getIntegrationStatus } from "@/lib/tenancy";
import { config } from "@/lib/env";
import { formatDateTime } from "@/lib/utils";
import { Bot, Store, Radio, ShoppingBag, Clock } from "lucide-react";

export const metadata = { title: "Integrations" };

export default async function IntegrationsPage() {
  const ctx = await requireTenant();
  const s = await getIntegrationStatus(ctx.store.id);
  const aiConfigured = Boolean(config.gemini.apiKey);

  const cards = [
    {
      icon: Store, name: "Shopify", href: "/shopify",
      status: s.shopify?.status === "connected" ? "Connected" : s.shopify ? "Needs attention" : "Not connected",
      tone: s.shopify?.status === "connected" ? "green" as const : s.shopify ? "red" as const : "neutral" as const,
      detail: s.shopify?.shopDomain ? `${s.shopify.shopDomain} · last sync ${formatDateTime(s.shopify.lastSyncedAt)}` : "Verify orders, sync products and customers.",
    },
    {
      icon: Radio, name: "WhatsApp Business Cloud", href: "/whatsapp",
      status: s.whatsapp?.status === "connected" ? "Connected" : "Not connected",
      tone: s.whatsapp?.status === "connected" ? "green" as const : "neutral" as const,
      detail: s.whatsapp?.displayPhoneNumber ? `${s.whatsapp.displayPhoneNumber}` : "Receive return requests from customers.",
    },
    {
      icon: Bot, name: "Google Gemini (AI assistant)", href: "/insights",
      status: aiConfigured ? "Configured" : "Rule-based fallback",
      tone: aiConfigured ? "violet" as const : "amber" as const,
      detail: aiConfigured ? `Model: ${config.gemini.model}` : "GEMINI_API_KEY is not set. The assistant uses deterministic rules in English, Hindi and Hinglish.",
    },
  ];

  return (
    <>
      <PageHeader title="Integrations" description="Connection status for each channel. Credentials are encrypted and never shown in the browser." />
      <div className="grid gap-5 md:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.name} className="flex flex-col p-5">
            <div className="flex items-start justify-between gap-3">
              <span className="grid h-9 w-9 place-items-center rounded-lg bg-slate-100 text-slate-700"><c.icon className="h-4 w-4" /></span>
              <Badge tone={c.tone}>{c.status}</Badge>
            </div>
            <h2 className="mt-4 text-sm font-semibold text-slate-900">{c.name}</h2>
            <p className="mt-1 flex-1 text-xs text-slate-500">{c.detail}</p>
            <Link href={c.href} className={buttonClass("outline", "sm", "mt-4 w-full")}>Manage</Link>
          </Card>
        ))}
      </div>

      <Card className="mt-6">
        <CardHeader title="Coming later" description="Architecture is ready for these connectors. They are not part of the current MVP." />
        <div className="grid gap-4 p-5 md:grid-cols-2">
          {[
            { n: "Amazon", d: "Marketplace returns via SP-API. Requires a separate connector module." },
            { n: "Flipkart", d: "Returns via Flipkart Seller API. Requires a separate connector module." },
          ].map((x) => (
            <div key={x.n} className="flex items-start gap-3 rounded-lg border border-dashed border-slate-300 p-4">
              <ShoppingBag className="mt-0.5 h-4 w-4 text-slate-400" />
              <div>
                <p className="flex items-center gap-2 text-sm font-medium text-slate-800">{x.n} <Badge>Planned</Badge></p>
                <p className="mt-1 text-xs text-slate-500">{x.d}</p>
              </div>
            </div>
          ))}
        </div>
        <p className="flex items-center gap-2 px-5 pb-5 text-xs text-slate-500"><Clock className="h-3.5 w-3.5" />Future operations such as creating Shopify returns, issuing refunds and booking pickups will require explicit merchant authorisation.</p>
      </Card>
    </>
  );
}
