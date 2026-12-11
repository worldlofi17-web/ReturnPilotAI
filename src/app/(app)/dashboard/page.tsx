import Link from "next/link";
import { ArrowRight, ArrowUpRight, Check, ClipboardList, Inbox, Radio, ShieldCheck, Store } from "lucide-react";
import { openDemoWorkspaceAction } from "@/app/actions/merchant";
import { Badge, buttonClass, Card, CardHeader, EmptyState, Stat, STATUS_TONE } from "@/components/ui";
import { RangeSelect, ReasonDonut, RequestsAreaChart } from "@/components/client";
import { getDashboardData, resolveRange } from "@/lib/insights";
import { listReturns } from "@/lib/returns";
import { requireTenant, getIntegrationStatus } from "@/lib/tenancy";
import { formatDateTime, REASON_LABELS, STATUS_LABELS } from "@/lib/utils";

export const metadata = { title: "Overview" };

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const [sp, ctx] = await Promise.all([searchParams, requireTenant()]);
  const range = resolveRange(sp);
  const [data, review, integrations] = await Promise.all([
    getDashboardData(ctx.store.id, range),
    listReturns(ctx.store.id, { pageSize: 5, sort: "newest", status: "needs_review" }),
    getIntegrationStatus(ctx.store.id),
  ]);

  const shopifyOk = integrations.shopify?.status === "connected";
  const whatsappOk = integrations.whatsapp?.status === "connected";
  const needsSetup = !ctx.isDemo && (!shopifyOk || !whatsappOk);
  const storeName = integrations.shopify?.shopName || ctx.store.name;
  const reasonData = data.reasons.map(({ reason, n }) => ({ name: REASON_LABELS[reason] ?? "Unspecified", value: n }));

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-slate-500">{storeName}{ctx.isDemo ? " / Demo workspace" : ""}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight text-[#112922]">Returns overview</h1>
        </div>
        <RangeSelect value={range.key} />
      </header>

      <section className="relative isolate overflow-hidden rounded-2xl bg-[#101d1a] p-6 text-white sm:p-8">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(ellipse_at_85%_50%,#24473c,transparent_64%)]" />
        <div className="flex flex-wrap items-center justify-between gap-5">
          <div>
            <div className="flex items-center gap-2 text-sm font-medium text-[#98e9d9]">
              <ClipboardList aria-hidden="true" className="h-4 w-4" /> {needsSetup ? "Workspace setup" : "Review queue"}
            </div>
            <h2 className="mt-2 text-2xl font-semibold tracking-tight sm:text-3xl">
              {needsSetup ? "Get ready to receive returns" : review.total ? `${review.total} ${review.total === 1 ? "request needs" : "requests need"} your review` : "You're all caught up"}
            </h2>
            <p className="mt-2 text-sm text-[#bed3ca]">
              {needsSetup ? "Connect your store and WhatsApp number to start receiving requests." : review.total ? "Open a request to review the order, customer evidence, and policy checks." : "New WhatsApp returns will appear here when they need a decision."}
            </p>
          </div>
          <Link href={needsSetup ? (!shopifyOk ? "/shopify" : "/whatsapp") : review.total ? "/returns?status=needs_review" : "/returns"}
            className="inline-flex items-center gap-2 rounded-lg bg-[#72ead3] px-4 py-2.5 text-sm font-semibold text-[#10251f] hover:bg-[#a1f2e3]">
            {needsSetup ? (!shopifyOk ? "Connect Shopify" : "Connect WhatsApp") : review.total ? "Open review queue" : "View return history"} <ArrowUpRight aria-hidden="true" className="h-4 w-4" />
          </Link>
        </div>
      </section>

      {needsSetup && (
        <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Workspace setup">
          <SetupStep done={shopifyOk} icon={Store} title="Shopify" description="Sync products and verify orders" href="/shopify" />
          <SetupStep done={whatsappOk} icon={Radio} title="WhatsApp" description="Receive customer requests" href="/whatsapp" />
          <SetupStep icon={ShieldCheck} title="Return policy" description="Set your eligibility rules" href="/policies" />
        </section>
      )}

      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4" aria-label="Return metrics">
        <Stat label="Return requests" value={data.totals.total.toLocaleString()} hint={range.label} />
        <Stat label="Return rate" value={`${data.returnRate}%`} hint={`${data.orderCount} orders in range`} />
        <Stat label="Approved" value={data.totals.approved} hint={`${data.totals.rejected} rejected`} />
        <Stat label="Policy eligible" value={data.totals.eligible} hint="Passed policy checks" />
      </section>

      <Card>
        <CardHeader title="Needs review" action={<Link href="/returns" className={buttonClass("ghost", "sm")}>All returns <ArrowRight aria-hidden="true" className="h-3.5 w-3.5" /></Link>} />
        {review.rows.length ? (
          <ul className="divide-y divide-slate-100">
            {review.rows.map((request) => (
              <li key={request.id}>
                <Link href={`/returns/${request.id}`} className="grid grid-cols-[1fr_auto] items-center gap-2 px-5 py-4 hover:bg-[#f4faf6] sm:grid-cols-[1.5fr_1fr_auto] sm:gap-5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-[#155843]">RET-{request.displayNumber} <span className="ml-1 font-normal text-slate-500">{request.orderName}</span></p>
                    <p className="truncate text-xs text-slate-600">{request.productTitle ?? request.customerName ?? "Return request"}</p>
                  </div>
                  <span className="hidden text-xs text-slate-600 sm:block">{REASON_LABELS[request.reasonCategory ?? ""] ?? "Reason unavailable"}</span>
                  <div className="text-right">
                    <Badge tone={STATUS_TONE[request.status] ?? "neutral"}>{STATUS_LABELS[request.status] ?? request.status}</Badge>
                    <p className="mt-1 text-xs text-slate-500">{formatDateTime(request.requestedAt)}</p>
                  </div>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<Inbox aria-hidden="true" className="h-5 w-5" />} title="No requests to review" description="Verified requests from WhatsApp will appear here."
            action={needsSetup ? <form action={openDemoWorkspaceAction}><button className={buttonClass("outline", "sm")}>Explore sample data</button></form> : undefined} />
        )}
      </Card>

      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Return activity" description={range.label} />
          <div className="p-5">{data.totals.total ? <RequestsAreaChart data={data.series} /> : <EmptyState title="No activity in this period" description="Choose a wider date range to see earlier requests." />}</div>
        </Card>
        <Card>
          <CardHeader title="Why customers return items" />
          <div className="p-5">{reasonData.length ? <ReasonDonut data={reasonData} /> : <EmptyState title="No reasons in this period" description="Reasons appear once customers submit return requests." />}</div>
        </Card>
      </div>
    </div>
  );
}

function SetupStep({ done, icon: Icon, title, href, description }: { done?: boolean; icon: typeof Store; title: string; href: string; description: string }) {
  return (
    <Link href={href} className="flex items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 hover:border-[#8bb8a8]">
      <span className="grid h-9 w-9 flex-none place-items-center rounded-lg bg-[#eaf6ee] text-[#155843]"><Icon aria-hidden="true" className="h-4 w-4" /></span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-semibold text-slate-900">{title}</span>
        <span className="block text-xs text-slate-600">{done ? "Connected" : description}</span>
      </span>
      {done ? <Check aria-label="Connected" className="h-4 w-4 text-[#155843]" /> : <ArrowRight aria-hidden="true" className="h-4 w-4 text-slate-400" />}
    </Link>
  );
}

