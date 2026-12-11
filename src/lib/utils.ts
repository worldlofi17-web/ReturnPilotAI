import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(value: Date | string | null | undefined, opts?: Intl.DateTimeFormatOptions): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  return d.toLocaleDateString("en-US", opts ?? { month: "short", day: "numeric", year: "numeric" });
}

export function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return "—";
  const d = typeof value === "string" ? new Date(value) : value;
  return d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export function formatMoney(amount: string | number | null | undefined, currency = "USD"): string {
  if (amount === null || amount === undefined || amount === "") return "—";
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (Number.isNaN(n)) return "—";
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(n);
  } catch {
    return `${currency} ${n.toFixed(2)}`;
  }
}

export function pct(part: number, whole: number): number {
  return whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10;
}

export const REASON_LABELS: Record<string, string> = {
  wrong_size: "Wrong Size",
  damaged: "Damaged Product",
  wrong_product: "Wrong Product Received",
  quality_issue: "Quality Issue",
  not_as_described: "Product Not as Described",
  no_longer_needed: "No Longer Needed",
  other: "Other",
};

export const STATUS_LABELS: Record<string, string> = {
  new: "New",
  under_review: "Under Review",
  eligible: "Eligible",
  ineligible: "Ineligible",
  pending_approval: "Pending Approval",
  approved: "Approved",
  rejected: "Rejected",
  pickup_pending: "Pickup Pending",
  completed: "Completed",
  manual_review: "Manual Review",
};
