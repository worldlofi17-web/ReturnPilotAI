import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CheckCircle2, Clock, ImageIcon, XCircle, AlertTriangle, Sparkles } from "lucide-react";
import { and, asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { conversations, messages } from "@/db/schema";
import { Badge, Card, CardHeader, ELIGIBILITY_TONE, Field, PageHeader, STATUS_TONE } from "@/components/ui";
import { DecisionPanel } from "@/components/client";
import { getReturnDetail } from "@/lib/returns";
import { requireTenant } from "@/lib/tenancy";
import { signEvidenceUrl } from "@/lib/infra";
import { formatDateTime, formatMoney, REASON_LABELS, STATUS_LABELS } from "@/lib/utils";
import { maskPhone } from "@/lib/phone";

export const metadata = { title: "Return details" };

const RESULT_ICON = {
  pass: <CheckCircle2 className="h-4 w-4 flex-none text-emerald-600" />,
  fail: <XCircle className="h-4 w-4 flex-none text-rose-600" />,
  review: <AlertTriangle className="h-4 w-4 flex-none text-amber-600" />,
} as const;

export default async function ReturnDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const ctx = await requireTenant();
  const detail = await getReturnDetail(ctx.store.id, id);
  if (!detail) notFound();
  const { rr, order, customer, items, evidence, activity } = detail;

  const convo = rr.conversationId
    ? (await db.select().from(conversations).where(and(eq(conversations.id, rr.conversationId), eq(conversations.storeId, ctx.store.id))).limit(1))[0]
    : null;
  const thread = convo
    ? await db.select().from(messages).where(and(eq(messages.conversationId, convo.id), eq(messages.storeId, ctx.store.id))).orderBy(asc(messages.createdAt)).limit(200)
    : [];
  const evaluation = rr.policyEvaluation;

  return (
    <>
      <Link href="/returns" className="mb-4 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-3.5 w-3.5" />All returns</Link>
      <PageHeader
        title={`RET-${rr.displayNumber}`}
        description={`${rr.orderName} · requested ${formatDateTime(rr.requestedAt)}`}
        actions={
          <>
            <Badge tone={ELIGIBILITY_TONE[rr.eligibility] ?? "neutral"}>Policy: {STATUS_LABELS[rr.eligibility] ?? rr.eligibility}</Badge>
            <Badge tone={STATUS_TONE[rr.status] ?? "neutral"}>{STATUS_LABELS[rr.status] ?? rr.status}</Badge>
          </>
        }
      />

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="space-y-6 xl:col-span-2">
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader title="Customer" />
              <dl className="space-y-3 p-5 text-sm">
                <Row k="Name" v={customer ? `${customer.firstName ?? ""} ${customer.lastName ?? ""}`.trim() || rr.customerName : rr.customerName ?? "—"} />
                <Row k="Email" v={customer?.email ?? "—"} />
                <Row k="WhatsApp" v={maskPhone(rr.customerPhone)} />
                <Row k="Lifetime orders" v={customer ? String(customer.ordersCount) : "—"} />
              </dl>
            </Card>
            <Card>
              <CardHeader title="Shopify order" description="Verified against your store data" />
              <dl className="space-y-3 p-5 text-sm">
                <Row k="Order" v={rr.orderName} />
                <Row k="Placed" v={order ? formatDateTime(order.orderCreatedAt) : "—"} />
                <Row k="Delivered" v={order?.deliveredAt ? formatDateTime(order.deliveredAt) : "Not recorded"} />
                <Row k="Payment / fulfilment" v={order ? `${order.financialStatus ?? "—"} / ${order.fulfillmentStatus ?? "—"}` : "—"} />
                <Row k="Total" v={formatMoney(order?.totalAmount ?? null, order?.currency ?? "USD")} />
              </dl>
            </Card>
          </div>

          <Card>
            <CardHeader title="Products & reason" />
            <div className="divide-y divide-slate-100">
              {items.map((it) => (
                <div key={it.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 text-sm">
                  <div>
                    <p className="font-medium text-slate-900">{it.productTitle}</p>
                    <p className="text-xs text-slate-500">{[it.variantTitle, it.sku && `SKU ${it.sku}`].filter(Boolean).join(" · ") || "—"} · Qty {it.quantity}</p>
                  </div>
                  <Badge tone="violet">{REASON_LABELS[rr.reasonCategory ?? ""] ?? "No reason"}</Badge>
                </div>
              ))}
              {items.length === 0 && <p className="px-5 py-4 text-sm text-slate-500">No line items were recorded for this order.</p>}
            </div>
            <div className="border-t border-slate-100 px-5 py-4 text-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Customer&apos;s words</p>
              <p className="mt-1.5 whitespace-pre-wrap text-slate-800">{rr.reasonText || "—"}</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Customer evidence" description="Available to the workspace owner. Links expire after 10 minutes." />
            {evidence.length === 0 ? (
              <p className="flex items-center gap-2 px-5 py-6 text-sm text-slate-500"><ImageIcon className="h-4 w-4" />No photos were provided.</p>
            ) : (
              <div className="grid gap-4 p-5 sm:grid-cols-3">
                {evidence.map((e) => (
                  <a key={e.id} href={signEvidenceUrl(e.id)} target="_blank" rel="noopener noreferrer" className="group block overflow-hidden rounded-lg border border-slate-200">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={signEvidenceUrl(e.id)} alt="Customer product photo" className="aspect-square w-full object-cover transition group-hover:scale-[1.02]" />
                    <span className="block px-3 py-2 text-xs text-slate-500">{formatDateTime(e.createdAt)}</span>
                  </a>
                ))}
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Policy evaluation" description="Deterministic rules. The exact reason is shown for every check." />
            <ul className="divide-y divide-slate-100">
              {(evaluation?.checks ?? []).map((c, i) => (
                <li key={i} className="flex gap-3 px-5 py-3.5 text-sm">
                  {RESULT_ICON[c.result]}
                  <div>
                    <p className="font-medium capitalize text-slate-900">{c.rule.replace(/_/g, " ")}</p>
                    <p className="text-slate-600">{c.message}</p>
                  </div>
                </li>
              ))}
              {!evaluation && <li className="px-5 py-4 text-sm text-slate-500">No policy evaluation recorded.</li>}
            </ul>
          </Card>

          <Card>
            <CardHeader title="Conversation" description={convo ? `Status: ${convo.status}` : "No WhatsApp conversation linked"} />
            <div className="max-h-[480px] space-y-3 overflow-y-auto bg-slate-50/60 p-5">
              {thread.length === 0 && <p className="text-sm text-slate-500">No messages.</p>}
              {thread.map((m) => (
                <div key={m.id} className={`flex ${m.direction === "outbound" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[80%] rounded-2xl px-4 py-2.5 text-sm shadow-sm ${m.direction === "outbound" ? "bg-[#312E81] text-white" : "bg-white text-slate-800 ring-1 ring-slate-200"}`}>
                    {m.type === "image" && <p className="mb-1 flex items-center gap-1 text-xs opacity-80"><ImageIcon className="h-3 w-3" />Photo</p>}
                    <p className="whitespace-pre-wrap">{m.body || (m.type === "image" ? "(photo)" : "")}</p>
                    <p className={`mt-1 text-[10px] ${m.direction === "outbound" ? "text-indigo-200" : "text-slate-400"}`}>
                      {m.senderType === "ai" ? "AI assistant" : m.senderType === "customer" ? "Customer" : m.senderType} · {formatDateTime(m.createdAt)}
                      {m.direction === "outbound" && m.deliveryStatus !== "queued" ? ` · ${m.deliveryStatus}` : ""}
                      {m.errorMessage ? ` · ${m.errorMessage}` : ""}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-6">
          <Card className="p-5">
            <h2 className="text-sm font-semibold text-slate-900">Decision</h2>
            <p className="mt-1 text-xs text-slate-500">Approvals and rejections are saved first, then the customer is notified.</p>
            <div className="mt-4">
              <DecisionPanel requestId={rr.id} status={rr.status} eligibility={rr.eligibility as "eligible" | "ineligible" | "manual_review"} demo={ctx.isDemo} />
            </div>
            {rr.decisionNote && <p className="mt-4 rounded-lg bg-slate-50 p-3 text-xs text-slate-700"><strong>Note:</strong> {rr.decisionNote}</p>}
            {rr.rejectionReason && <p className="mt-2 rounded-lg bg-rose-50 p-3 text-xs text-rose-800"><strong>Rejection reason:</strong> {rr.rejectionReason}</p>}
          </Card>

          <Card>
            <CardHeader title="AI summary" action={<Sparkles className="h-4 w-4 text-indigo-600" />} />
            <div className="space-y-2 p-5 text-sm text-slate-700">
              <p>{rr.aiSummary ?? "No summary yet."}</p>
              <p className="text-[11px] text-slate-400">Generated from the conversation. The model classifies and summarises; the policy engine decides.</p>
            </div>
          </Card>

          <Card>
            <CardHeader title="Activity" />
            <ol className="space-y-4 p-5">
              {activity.length === 0 && <li className="text-sm text-slate-500">No activity yet.</li>}
              {activity.map((a) => (
                <li key={a.id} className="flex gap-3 text-sm">
                  <Clock className="mt-0.5 h-4 w-4 flex-none text-slate-400" />
                  <div>
                    <p className="font-medium text-slate-900">{a.action.replace(/[._]/g, " ")}</p>
                    <p className="text-xs text-slate-500">{a.actorType} · {formatDateTime(a.createdAt)}</p>
                    {typeof a.metadata?.note === "string" && a.metadata.note && <p className="mt-1 text-xs text-slate-600">“{a.metadata.note}”</p>}
                  </div>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>
    </>
  );
}

function Row({ k, v }: { k: string; v: string | null | undefined }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-slate-500">{k}</dt>
      <dd className="text-right font-medium text-slate-900">{v || "—"}</dd>
    </div>
  );
}

void Field;
