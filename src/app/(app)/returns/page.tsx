import Link from "next/link";
import { ArrowRight, RotateCcw, Search, SlidersHorizontal } from "lucide-react";
import { Badge, buttonClass, Card, ELIGIBILITY_TONE, EmptyState, inputClass, STATUS_TONE } from "@/components/ui";
import { ExportCsvButton } from "@/components/client";
import { listReturns, type ReturnFilters } from "@/lib/returns";
import { requireTenant } from "@/lib/tenancy";
import { formatDateTime, REASON_LABELS, STATUS_LABELS } from "@/lib/utils";

export const metadata = { title: "Returns inbox" };

const tabs = [["", "All requests"], ["needs_review", "Needs review"], ["approved", "Approved"], ["rejected", "Rejected"]] as const;
const sorts = [["newest", "Newest first"], ["oldest", "Oldest first"], ["order", "Order number"], ["status", "Status"]];
const policies = [["eligible", "Eligible"], ["ineligible", "Ineligible"], ["manual_review", "Manual review"]];

export default async function ReturnsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [params, ctx] = await Promise.all([searchParams, requireTenant()]);
  const keys = ["q", "status", "eligibility", "reason", "from", "to", "sort", "page"] as const;
  const search = Object.fromEntries(keys.flatMap((key) => {
    const value = params[key];
    return typeof value === "string" && value ? [[key, value]] : [];
  })) as Partial<Record<(typeof keys)[number], string>>;

  const { q, status = "", eligibility, reason, from, to, sort, page } = search;
  const result = await listReturns(ctx.store.id, { q, status, eligibility, reason, from, to, sort: sort as ReturnFilters["sort"], page: Number(page ?? 1) });
  const tabHref = (value: string) => {
    const next = new URLSearchParams(search);
    next.delete("page");
    if (value) next.set("status", value);
    else next.delete("status");
    return next.size ? `/returns?${next}` : "/returns";
  };
  const pageHref = (value: number) => {
    const next = new URLSearchParams(search);
    next.set("page", String(value));
    return `/returns?${next}`;
  };
  const hasFilters = Boolean(q || reason || eligibility || from || to);
  const filtered = Boolean(status || hasFilters);

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight text-[#112922]">Returns inbox</h1>
          <p className="mt-1 text-sm text-slate-600">Review customer requests, evidence and policy checks.</p>
        </div>
        <ExportCsvButton filters={search} />
      </header>

      <Card className="overflow-hidden">
        <nav aria-label="Return status" className="flex gap-4 overflow-x-auto border-b border-slate-200 px-4 sm:gap-6 sm:px-5">
          {tabs.map(([value, label]) => (
            <Link key={label} href={tabHref(value)} aria-current={status === value ? "page" : undefined} className={`shrink-0 border-b-2 py-3 text-sm font-medium ${status === value ? "border-[#155843] text-[#155843]" : "border-transparent text-slate-600 hover:text-[#155843]"}`}>
              {label}
            </Link>
          ))}
        </nav>
        <form action="/returns" className="space-y-3 border-b border-slate-200 p-4 sm:p-5">
          {status && <input name="status" value={status} type="hidden" />}
          <div className="flex flex-wrap items-center gap-3">
            <label className="relative min-w-0 flex-1 basis-48">
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input type="search" name="q" aria-label="Find a return" defaultValue={q ?? ""} maxLength={150} placeholder="Search by return, order, or customer" className={inputClass + " pl-9"} />
            </label>
            <button className={buttonClass("primary")}>Apply filters</button>
            {hasFilters && <Link href={status ? "/returns?status=" + encodeURIComponent(status) : "/returns"} className={buttonClass("ghost")}>Clear</Link>}
          </div>
          <details open={Boolean(eligibility || reason || from || to || sort)} className="text-sm">
            <summary className="flex w-fit cursor-pointer items-center gap-2 rounded-sm py-1 text-slate-700 hover:text-[#155843]"><SlidersHorizontal aria-hidden="true" className="h-4 w-4" /> More filters</summary>
            <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-5">
              <FilterSelect label="Policy outcome" name="eligibility" value={eligibility} options={policies} />
              <FilterSelect label="Reason" name="reason" value={reason} options={Object.entries(REASON_LABELS)} />
              <FilterSelect label="Sort" name="sort" value={sort ?? "newest"} options={sorts} />
              <label className="space-y-1 text-xs font-medium text-slate-600">From<input name="from" type="date" defaultValue={from} className={inputClass} /></label>
              <label className="space-y-1 text-xs font-medium text-slate-600">To<input name="to" type="date" defaultValue={to} className={inputClass} /></label>
            </div>
          </details>
        </form>

        {result.rows.length ? (
          <ul className="divide-y divide-slate-100">
            {result.rows.map((request) => (
              <li key={request.id}>
                <Link href={`/returns/${request.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-4 py-4 hover:bg-[#f4faf6] sm:px-5 md:grid-cols-[1fr_1.5fr_1fr_1fr_auto] md:gap-4">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold text-[#155843]">RET-{request.displayNumber}</p>
                    <p className="truncate text-xs text-slate-500">Order {request.orderName ?? "Unavailable"}</p>
                  </div>
                  <div className="order-3 col-span-2 min-w-0 md:order-none md:col-span-1">
                    <p className="truncate text-sm font-medium text-slate-800">{request.productTitle ?? "Product unavailable"}</p>
                    <p className="truncate text-xs text-slate-500">{request.customerName ?? "Customer unavailable"}</p>
                  </div>
                  <div className="hidden min-w-0 md:block">
                    <p className="truncate text-sm text-slate-700">{REASON_LABELS[request.reasonCategory ?? ""] ?? "Reason unavailable"}</p>
                    <p className="truncate text-xs text-slate-500">{formatDateTime(request.requestedAt)}</p>
                  </div>
                  <div className="flex flex-col items-end gap-1 md:items-start">
                    <Badge tone={STATUS_TONE[request.status] ?? "neutral"}>{STATUS_LABELS[request.status] ?? request.status}</Badge>
                    <Badge tone={ELIGIBILITY_TONE[request.eligibility] ?? "neutral"}>{STATUS_LABELS[request.eligibility] ?? request.eligibility}</Badge>
                  </div>
                  <ArrowRight aria-hidden="true" className="hidden h-4 w-4 text-[#155843] md:block" />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState icon={<RotateCcw aria-hidden="true" className="h-5 w-5" />}
            title={filtered ? "No matching requests" : "No return requests yet"}
            description={filtered ? "Clear filters to see other requests." : "Verified requests from WhatsApp will appear here."}
            action={filtered ? <Link href="/returns" className={buttonClass("outline", "sm")}>View all requests</Link> : undefined} />
        )}

        {result.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-xs text-slate-600">
            <span>{(result.page - 1) * result.pageSize + 1} to {Math.min(result.page * result.pageSize, result.total)} of {result.total}</span>
            <div className="flex gap-2">
              {result.page > 1 && <Link href={pageHref(result.page - 1)} className={buttonClass("outline", "sm")}>Previous</Link>}
              {result.page < result.pages && <Link href={pageHref(result.page + 1)} className={buttonClass("outline", "sm")}>Next</Link>}
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}

function FilterSelect({ label, name, value, options }: { label: string; name: string; value?: string; options: string[][] }) {
  return (
    <label className="space-y-1 text-xs font-medium text-slate-600">
      {label}
      <select name={name} defaultValue={value ?? ""} className={inputClass}>
        <option value="">Any</option>
        {options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
      </select>
    </label>
  );
}

