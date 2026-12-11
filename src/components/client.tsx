"use client";

import Link from "next/link";
import { Brand } from "@/components/brand";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useActionState, useEffect, useRef, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis, Area, AreaChart, Legend } from "recharts";
import {
  BarChart3, Bell, BookOpen, ChevronDown, CircleCheck, FileText, Home, Lightbulb, LogOut, Menu, Package, PlugZap, Radio, Settings, ShieldCheck,
  Store, User, Users, X, RotateCcw, Sparkles, Download, Check,
} from "lucide-react";
import { Button, buttonClass, Field, inputClass, Select, Textarea, Input } from "@/components/ui";
import type { ActionResult } from "@/app/actions/merchant";
import { decideReturnAction, exportReturnsAction, switchStoreAction } from "@/app/actions/merchant";
import { logoutAction } from "@/app/actions/auth";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Dialog (confirmation + forms)
// ---------------------------------------------------------------------------

export function Dialog({ open, onClose, title, description, children }: { open: boolean; onClose: () => void; title: string; description?: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-900/40 p-4 backdrop-blur-[2px]" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="w-full max-w-md animate-[fadeUp_160ms_ease-out] rounded-xl bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            {description && <p className="mt-1 text-sm text-slate-500">{description}</p>}
          </div>
          <button onClick={onClose} className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="mt-5">{children}</div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Server-action forms with toast feedback and pending state
// ---------------------------------------------------------------------------

export function ActionForm({
  action,
  children,
  submitLabel,
  pendingLabel = "Saving…",
  className,
  successRedirect,
  hideSubmit,
}: {
  action: (prev: ActionResult, formData: FormData) => Promise<ActionResult>;
  children: ReactNode;
  submitLabel: string;
  pendingLabel?: string;
  className?: string;
  successRedirect?: string;
  hideSubmit?: boolean;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false } as ActionResult);
  const router = useRouter();
  const lastState = useRef<ActionResult | null>(null);
  useEffect(() => {
    if (state === lastState.current || (!state.error && !state.message)) return;
    lastState.current = state;
    if (state.error) toast.error(state.error);
    if (state.ok && state.message) {
      toast.success(state.message);
      if (successRedirect) router.push(successRedirect);
    }
  }, [state, router, successRedirect]);
  return (
    <form action={formAction} className={cn("space-y-4", className)}>
      {children}
      {!hideSubmit && (
        <div className="flex items-center gap-3 pt-1">
          <Button type="submit" disabled={pending}>
            {pending ? pendingLabel : submitLabel}
          </Button>
        </div>
      )}
    </form>
  );
}

/** Auth-style form: shows inline error messages (no toasts) and redirects happen server-side. */
export function InlineForm({
  action,
  children,
  submitLabel,
}: {
  action: (prev: { error?: string; ok?: boolean; message?: string }, formData: FormData) => Promise<{ error?: string; ok?: boolean; message?: string }>;
  children: ReactNode;
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, {} as { error?: string; ok?: boolean; message?: string });
  return (
    <form action={formAction} className="space-y-4">
      {children}
      {state.error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{state.error}</p>}
      {state.message && <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{state.message}</p>}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? "Please wait…" : submitLabel}
      </Button>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Return decisions (approve / reject / request info) with confirmation dialogs
// ---------------------------------------------------------------------------

type Eligibility = "eligible" | "ineligible" | "manual_review";

export function DecisionPanel({ requestId, status, eligibility, demo }: { requestId: string; status: string; eligibility: Eligibility; demo: boolean }) {
  const [dialog, setDialog] = useState<null | "approve" | "reject" | "info">(null);
  const [note, setNote] = useState("");
  const [override, setOverride] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const terminal = ["approved", "rejected", "completed"].includes(status);
  const needsOverride = eligibility !== "eligible";

  const run = (action: "approve" | "reject" | "request_info" | "mark_pickup" | "mark_completed") => {
    startTransition(async () => {
      const res = await decideReturnAction({
        requestId,
        action,
        note: action === "reject" ? undefined : note,
        rejectionReason: action === "reject" ? note : undefined,
        overrideConfirmed: override,
      });
      if (res.ok) {
        toast.success(res.message ?? "Saved");
        setDialog(null);
        setNote("");
        setOverride(false);
        router.refresh();
      } else {
        toast.error(res.error ?? "Could not save");
      }
    });
  };

  return (
    <div className="space-y-3">
      {demo && <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800">Demo workspace: decisions are disabled.</p>}
      <div className="grid gap-2 sm:grid-cols-1">
        {status === "approved" ? (
          <Button onClick={() => run("mark_pickup")} disabled={pending || demo} variant="outline">Mark pickup pending</Button>
        ) : null}
        {status === "pickup_pending" || status === "approved" ? (
          <Button onClick={() => run("mark_completed")} disabled={pending || demo} variant="outline">Mark completed</Button>
        ) : null}
        <Button onClick={() => setDialog("approve")} disabled={terminal || pending || demo}><CircleCheck className="h-4 w-4" />Approve return</Button>
        <Button onClick={() => setDialog("reject")} disabled={terminal || pending || demo} variant="outline" className="text-rose-700">Reject return</Button>
        <Button onClick={() => setDialog("info")} disabled={terminal || pending || demo} variant="ghost">Request more information</Button>
      </div>

      <Dialog open={dialog === "approve"} onClose={() => setDialog(null)} title="Approve this return?" description="The customer will be notified on WhatsApp after the approval is saved.">
        {needsOverride && (
          <div className="mb-4 space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
            <p>The policy check is <strong>{eligibility.replace("_", " ")}</strong>. Approving overrides the policy.</p>
            <label className="flex items-center gap-2"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> I confirm this override</label>
          </div>
        )}
        <Field label={needsOverride ? "Override note (required)" : "Internal note (optional)"}>
          <Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
          <Button onClick={() => run("approve")} disabled={pending || (needsOverride && (!override || !note.trim()))}>Confirm approval</Button>
        </div>
      </Dialog>

      <Dialog open={dialog === "reject"} onClose={() => setDialog(null)} title="Reject this return?" description="A rejection reason is required and will be shared with the customer.">
        <Field label="Rejection reason"><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Item shows signs of use beyond the return condition." /></Field>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
          <Button variant="danger" onClick={() => run("reject")} disabled={pending || note.trim().length < 3}>Reject return</Button>
        </div>
      </Dialog>

      <Dialog open={dialog === "info"} onClose={() => setDialog(null)} title="Request more information" description="Tell the customer what you need. They receive this on WhatsApp.">
        <Field label="Message to customer"><Textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Please send a photo of the size label." /></Field>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => setDialog(null)}>Cancel</Button>
          <Button onClick={() => run("request_info")} disabled={pending || !note.trim()}>Send request</Button>
        </div>
      </Dialog>
    </div>
  );
}

// ---------------------------------------------------------------------------
// URL-driven filters (search, status, date range) and CSV export
// ---------------------------------------------------------------------------

export function UrlFilters({ fields }: { fields: Array<{ name: string; label: string; options?: Array<[string, string]>; type?: "text" | "date" }> }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const update = (name: string, value: string) => {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(name, value);
    else next.delete(name);
    next.delete("page");
    router.push(`${pathname}?${next.toString()}`);
  };
  return (
    <div className="flex flex-wrap items-end gap-3">
      {fields.map((f) => (
        <div key={f.name} className={cn(f.type === "text" ? "min-w-[220px] flex-1" : "w-auto")}>
          <label className="mb-1 block text-xs font-medium text-slate-600">{f.label}</label>
          {f.options ? (
            <Select defaultValue={params.get(f.name) ?? ""} onChange={(e) => update(f.name, e.target.value)} aria-label={f.label} className="min-w-[160px]">
              <option value="">All</option>
              {f.options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          ) : (
            <Input
              type={f.type ?? "text"}
              defaultValue={params.get(f.name) ?? ""}
              placeholder={f.type === "text" ? "Search order, customer, phone or RET-ID" : undefined}
              onKeyDown={(e) => e.key === "Enter" && update(f.name, (e.target as HTMLInputElement).value)}
              onBlur={(e) => e.target.value !== (params.get(f.name) ?? "") && update(f.name, e.target.value)}
              aria-label={f.label}
            />
          )}
        </div>
      ))}
    </div>
  );
}

export function RangeSelect({ value }: { value: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  return (
    <Select
      aria-label="Date range"
      defaultValue={value}
      onChange={(e) => {
        const next = new URLSearchParams(params.toString());
        next.set("range", e.target.value);
        if (e.target.value !== "custom") { next.delete("from"); next.delete("to"); }
        router.push(`${pathname}?${next.toString()}`);
      }}
      className="w-auto min-w-[160px]"
    >
      <option value="today">Today</option>
      <option value="7d">Last 7 days</option>
      <option value="30d">Last 30 days</option>
      <option value="90d">Last 90 days</option>
      <option value="custom">Custom range</option>
    </Select>
  );
}

export function ExportCsvButton({ filters }: { filters: Record<string, string> }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const res = await exportReturnsAction(filters);
          if (!res.ok || !res.csv) {
            toast.error(res.error ?? "Export failed");
            return;
          }
          const blob = new Blob([res.csv], { type: "text/csv;charset=utf-8" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `returns-${new Date().toISOString().slice(0, 10)}.csv`;
          a.click();
          URL.revokeObjectURL(url);
          toast.success("CSV exported");
        })
      }
    >
      <Download className="h-3.5 w-3.5" /> Export CSV
    </Button>
  );
}

// ---------------------------------------------------------------------------
// Charts (real data is passed in from server components)
// ---------------------------------------------------------------------------

const PALETTE = ["#312E81", "#0EA5E9", "#10B981", "#F59E0B", "#F43F5E", "#8B5CF6", "#64748B", "#14B8A6"];
const tooltipStyle = { borderRadius: 8, border: "1px solid #e2e8f0", fontSize: 12, boxShadow: "0 4px 12px rgba(15,23,42,.08)" };

export function RequestsAreaChart({ data }: { data: Array<{ date: string; requests: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <AreaChart data={data} margin={{ left: -10, right: 8, top: 8 }}>
        <defs>
          <linearGradient id="reqFill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0%" stopColor="#312E81" stopOpacity={0.18} />
            <stop offset="100%" stopColor="#312E81" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
        <XAxis dataKey="date" tick={{ fontSize: 11, fill: "#64748b" }} tickFormatter={(v: string) => v.slice(5)} axisLine={false} tickLine={false} minTickGap={24} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tooltipStyle} />
        <Area type="monotone" dataKey="requests" name="Requests" stroke="#312E81" strokeWidth={2} fill="url(#reqFill)" />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function ReasonDonut({ data }: { data: Array<{ name: string; value: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <PieChart>
        <Pie data={data} dataKey="value" nameKey="name" innerRadius={58} outerRadius={88} paddingAngle={2} strokeWidth={0}>
          {data.map((_, i) => <Cell key={i} fill={PALETTE[i % PALETTE.length]} />)}
        </Pie>
        <Tooltip contentStyle={tooltipStyle} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

export function HorizontalBars({ data, color = "#312E81" }: { data: Array<{ name: string; value: number }>; color?: string }) {
  return (
    <ResponsiveContainer width="100%" height={Math.max(180, data.length * 36)}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" horizontal={false} />
        <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 11, fill: "#334155" }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tooltipStyle} />
        <Bar dataKey="value" fill={color} radius={[0, 4, 4, 0]} barSize={14} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function StackedMonthly({ data }: { data: Array<{ month: string; approved: number; rejected: number; requests: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={260}>
      <BarChart data={data} margin={{ left: -10, right: 8, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tooltipStyle} />
        <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
        <Bar dataKey="approved" name="Approved" stackId="a" fill="#10B981" />
        <Bar dataKey="rejected" name="Rejected" stackId="a" fill="#F43F5E" radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

export function TrendLine({ data }: { data: Array<{ month: string; requests: number }> }) {
  return (
    <ResponsiveContainer width="100%" height={240}>
      <LineChart data={data} margin={{ left: -10, right: 8, top: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
        <XAxis dataKey="month" tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#64748b" }} axisLine={false} tickLine={false} />
        <Tooltip contentStyle={tooltipStyle} />
        <Line type="monotone" dataKey="requests" stroke="#0EA5E9" strokeWidth={2} dot={{ r: 3 }} />
      </LineChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
// App shell: sidebar, top bar, store switcher, mobile navigation
// ---------------------------------------------------------------------------

const NAV = [
  { label: "Workspace", links: [
    { href: "/dashboard", label: "Overview", icon: Home },
    { href: "/returns", label: "Returns", icon: RotateCcw },
    { href: "/notifications", label: "Notifications", icon: Bell },
  ] },
  { label: "Store", links: [
    { href: "/customers", label: "Customers", icon: Users },
    { href: "/products", label: "Products", icon: Package },
    { href: "/analytics", label: "Analytics", icon: BarChart3 },
    { href: "/insights", label: "Insights", icon: Sparkles },
  ] },
  { label: "Setup", links: [
    { href: "/integrations", label: "Integrations", icon: PlugZap },
    { href: "/shopify", label: "Shopify", icon: Store },
    { href: "/whatsapp", label: "WhatsApp", icon: Radio },
    { href: "/policies", label: "Return policy", icon: ShieldCheck },
    { href: "/profile", label: "Profile", icon: Settings },
  ] },
];

export function AppShell({
  children,
  user,
  stores,
  activeStoreId,
  isDemo,
  unread,
}: {
  children: ReactNode;
  user: { name: string; email: string; verified: boolean };
  stores: Array<{ id: string; name: string; isDemo: boolean }>;
  activeStoreId: string;
  isDemo: boolean;
  unread: number;
}) {
  const pathname = usePathname();
  const [drawerPath, setDrawerPath] = useState<string | null>(null);
  const open = drawerPath === pathname;
  const [menu, setMenu] = useState(false);
  const router = useRouter();
  const [, start] = useTransition();

  const switchTo = (id: string) => start(async () => {
    const r = await switchStoreAction(id);
    if (r.ok) { toast.success("Workspace switched"); router.refresh(); }
    else toast.error(r.error ?? "Could not switch");
  });

  const nav = (
    <nav className="space-y-5" aria-label="Main">
      {NAV.map((group) => (
        <div key={group.label}>
          <p className="mb-1.5 px-3 text-xs font-medium text-slate-500">{group.label}</p>
          <ul className="space-y-0.5">
            {group.links.map(({ href, label, icon: Icon }) => {
              const active = pathname === href || pathname.startsWith(href + "/");
              return (
                <li key={href}>
                  <Link href={href} onClick={() => setDrawerPath(null)} aria-current={active ? "page" : undefined} className={cn(
                    "flex items-center gap-3 rounded-lg px-3 py-2 text-[13px] font-medium transition-colors",
                    active ? "bg-[#e0f2e9] text-[#155843]" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900",
                  )}>
                    <Icon aria-hidden="true" className="h-4 w-4" />
                    {label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );

  return (
    <div className="min-h-screen bg-[#F6F7F9]">
      {/* Desktop sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-slate-200 bg-white lg:flex">
        <div className="flex h-14 items-center gap-2.5 border-b border-slate-100 px-5">
          <Brand href="/dashboard" />
        </div>
        <div className="flex-1 overflow-y-auto px-3 py-4">{nav}</div>
      </aside>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/40" onClick={() => setDrawerPath(null)} />
          <aside className="absolute inset-y-0 left-0 w-72 bg-white p-4 shadow-xl">
            <div className="mb-4 flex items-center justify-between"><Brand href="/dashboard" /><button onClick={() => setDrawerPath(null)} aria-label="Close menu"><X className="h-5 w-5" /></button></div>
            {nav}
          </aside>
        </div>
      )}

      <div className="lg:pl-64">
        <header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-slate-200/80 bg-white/85 px-4 backdrop-blur sm:px-6">
          <button className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setDrawerPath(pathname)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          <div className="relative">
            <select
              aria-label="Switch workspace"
              value={activeStoreId}
              onChange={(e) => switchTo(e.target.value)}
              className="h-8 max-w-[220px] appearance-none truncate rounded-lg border border-slate-200 bg-white py-0 pl-3 pr-8 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
            >
              {stores.map((s) => <option key={s.id} value={s.id}>{s.isDemo ? "◦ " : ""}{s.name}</option>)}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2 top-2 h-4 w-4 text-slate-400" />
          </div>
          {isDemo && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">DEMO DATA</span>}
          <div className="ml-auto flex items-center gap-2">
            <Link href="/notifications" className="relative rounded-md p-2 text-slate-500 hover:bg-slate-100" aria-label="Notifications">
              <Bell className="h-4 w-4" />
              {unread > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-rose-500" />}
            </Link>
            <div className="relative">
              <button onClick={() => setMenu((m) => !m)} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100" aria-expanded={menu}>
                <span className="grid h-7 w-7 place-items-center rounded-full bg-[#312E81] text-[11px] font-semibold text-white">{user.name.slice(0, 1).toUpperCase()}</span>
                <span className="hidden text-left sm:block">
                  <span className="block text-xs font-medium text-slate-800">{user.name}</span>
                </span>
              </button>
              {menu && (
                <div className="absolute right-0 mt-2 w-60 rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
                  <div className="px-3 py-2">
                    <p className="text-xs font-medium text-slate-900">{user.name}</p>
                    <p className="truncate text-xs text-slate-500">{user.email}</p>
                    {!user.verified && <p className="mt-1 text-[11px] text-amber-700">Email not verified</p>}
                  </div>
                  <Link href="/profile" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-50"><User className="h-4 w-4" />Profile</Link>
                  <form action={logoutAction}>
                    <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-rose-700 hover:bg-rose-50"><LogOut className="h-4 w-4" />Sign out</button>
                  </form>
                </div>
              )}
            </div>
          </div>
        </header>
        {!user.verified && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 sm:px-6">
            Please verify your email address. Check your inbox for the verification link.
          </div>
        )}
        <main className="mx-auto w-full max-w-[1400px] px-4 py-6 sm:px-6 lg:py-8">{children}</main>
      </div>
    </div>
  );
}

/** Lightweight "Copy to clipboard" for webhook URLs and similar values. */
export function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">{value}</code>
      <button
        className={buttonClass("outline", "sm")}
        aria-label={`Copy ${label}`}
        onClick={async () => {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}

export function GuideList({ items }: { items: string[] }) {
  return (
    <ol className="space-y-2 text-sm text-slate-600">
      {items.map((t, i) => (
        <li key={i} className="flex gap-3"><span className="mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-full bg-slate-100 text-[11px] font-semibold text-slate-600">{i + 1}</span>{t}</li>
      ))}
    </ol>
  );
}

export { BookOpen, Lightbulb, Input, inputClass };
