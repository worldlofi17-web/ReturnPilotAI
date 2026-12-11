import "server-only";
import { and, count, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  activityLogs,
  customers,
  orders,
  returnAnalytics,
  returnEvidence,
  returnItems,
  returnPolicies,
  returnRequests,
  type ReturnRequest,
} from "@/db/schema";
import { evaluateReturn, DEFAULT_POLICY, type PolicyInput, type PolicyEvaluation } from "@/lib/policy";
import { logActivity } from "@/lib/infra";
import { notifyMerchant, sendCustomerMessage } from "@/lib/messaging";
import { render, TEMPLATES } from "@/lib/ai";

export const REVIEW_STATUSES = ["new", "under_review", "pending_approval"] as const;
export const TERMINAL_STATUSES = ["approved", "rejected", "completed"] as const;

export async function getActivePolicy(storeId: string): Promise<{ id: string | null; input: PolicyInput; name: string }> {
  const [row] = await db
    .select()
    .from(returnPolicies)
    .where(and(eq(returnPolicies.storeId, storeId), eq(returnPolicies.isActive, true)))
    .orderBy(desc(returnPolicies.updatedAt))
    .limit(1);
  if (!row) return { id: null, input: DEFAULT_POLICY, name: "Default policy (not configured)" };
  return {
    id: row.id,
    name: row.name,
    input: {
      returnWindowDays: row.returnWindowDays,
      eligibleProductTypes: row.eligibleProductTypes,
      nonReturnableProductTypes: row.nonReturnableProductTypes,
      nonReturnableTags: row.nonReturnableTags,
      finalSaleTags: row.finalSaleTags,
      requiresUnused: row.requiresUnused,
      requiresOriginalPackaging: row.requiresOriginalPackaging,
      requiresPhotoEvidence: row.requiresPhotoEvidence,
      photoRequiredReasons: row.photoRequiredReasons,
    },
  };
}

export type OrderRow = typeof orders.$inferSelect;

export function evaluateForOrder(
  policy: { input: PolicyInput },
  order: OrderRow,
  facts: { reasonCategory: string; hasPhotoEvidence: boolean; customerConfirmedUnused?: boolean; customerConfirmedPackaging?: boolean },
): PolicyEvaluation {
  return evaluateReturn(
    policy.input,
    {
      orderName: order.name,
      orderCreatedAt: order.orderCreatedAt,
      deliveredAt: order.deliveredAt,
      fulfilledAt: order.fulfilledAt,
      cancelledAt: order.cancelledAt,
      lineItems: order.lineItems.map((li) => ({ title: li.title, productType: li.productType, tags: li.tags, quantity: li.quantity })),
    },
    facts,
  );
}

/**
 * Creates a return request after the conversation has collected a reason (and
 * photo, when policy demands it). Policy evaluation is deterministic; the
 * request status reflects the policy outcome, but a merchant still makes the decision.
 */
export async function submitReturnRequest(params: {
  storeId: string;
  order: OrderRow;
  conversationId: string | null;
  customerPhone: string | null;
  customerName: string | null;
  reasonCategory: string;
  reasonText: string | null;
  evidenceIds: string[];
  aiSummary: string | null;
  aiClassification: Record<string, unknown> | null;
  idempotencyKey: string;
}): Promise<ReturnRequest> {
  const policy = await getActivePolicy(params.storeId);
  const evaluation = evaluateForOrder(policy, params.order, {
    reasonCategory: params.reasonCategory,
    hasPhotoEvidence: params.evidenceIds.length > 0,
  });

  const existing = await db
    .select()
    .from(returnRequests)
    .where(and(eq(returnRequests.storeId, params.storeId), eq(returnRequests.idempotencyKey, params.idempotencyKey)))
    .limit(1);
  if (existing[0]) return existing[0];

  const status = evaluation.decision === "eligible" ? "pending_approval" : "under_review";

  const created = await db.transaction(async (tx) => {
    const [rr] = await tx
      .insert(returnRequests)
      .values({
        storeId: params.storeId,
        orderId: params.order.id,
        orderName: params.order.name,
        customerId: params.order.customerId,
        customerName: params.customerName ?? params.order.customerName,
        customerPhone: params.customerPhone,
        conversationId: params.conversationId,
        policyId: policy.id,
        status,
        eligibility: evaluation.decision,
        reasonCategory: params.reasonCategory,
        reasonText: params.reasonText,
        aiSummary: params.aiSummary,
        aiClassification: params.aiClassification,
        policyEvaluation: evaluation,
        idempotencyKey: params.idempotencyKey,
      })
      .returning();

    if (params.order.lineItems.length) {
      await tx.insert(returnItems).values(
        params.order.lineItems.map((li) => ({
          storeId: params.storeId,
          returnRequestId: rr.id,
          lineItemId: li.id,
          productTitle: li.title,
          variantTitle: li.variantTitle,
          sku: li.sku,
          quantity: li.quantity,
          reasonCategory: params.reasonCategory,
          reasonText: params.reasonText,
        })),
      );
    }
    if (params.evidenceIds.length) {
      await tx
        .update(returnEvidence)
        .set({ returnRequestId: rr.id })
        .where(and(eq(returnEvidence.storeId, params.storeId), inArray(returnEvidence.id, params.evidenceIds)));
    }
    await tx.insert(activityLogs).values({
      storeId: params.storeId,
      actorType: "system",
      action: "return.created",
      entityType: "return_request",
      entityId: rr.id,
      metadata: { order: params.order.name, eligibility: evaluation.decision, reason: params.reasonCategory, policy: policy.name },
    });
    return rr;
  });

  await notifyMerchant({
    storeId: params.storeId,
    type: "return.new",
    title: `New return request RET-${created.displayNumber}`,
    body: `${created.customerName ?? "A customer"} requested a return for ${params.order.name}. Policy check: ${evaluation.decision.replace("_", " ")}.`,
    link: `/returns/${created.id}`,
    idempotencyKey: `return.new:${created.id}`,
  });
  if (evaluation.decision === "eligible") {
    await notifyMerchant({
      storeId: params.storeId,
      type: "return.pending_approval",
      title: `Approval needed: RET-${created.displayNumber}`,
      body: `${params.order.name} passed all policy checks and is waiting for your approval.`,
      link: `/returns/${created.id}`,
      idempotencyKey: `return.pending:${created.id}`,
    });
  }
  await refreshAnalytics(params.storeId, new Date());
  return created;
}

export type DecisionAction = "approve" | "reject" | "request_info" | "mark_pickup" | "mark_completed";

/**
 * Merchant decision. Each branch saves first, writes an activity log, and only
 * then queues the customer notification (idempotent per decision).
 */
export async function applyDecision(params: {
  storeId: string;
  requestId: string;
  actorUserId: string;
  action: DecisionAction;
  note?: string;
  rejectionReason?: string;
  overrideConfirmed?: boolean;
}): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  const [rr] = await db
    .select()
    .from(returnRequests)
    .where(and(eq(returnRequests.id, params.requestId), eq(returnRequests.storeId, params.storeId)))
    .limit(1);
  if (!rr) return { ok: false, error: "Return request not found." };
  const terminal = (TERMINAL_STATUSES as readonly string[]).includes(rr.status);

  const now = new Date();
  let nextStatus: string;
  let customerText: string | null = null;
  const idemKey = `customer.${params.action}:${rr.id}:${rr.status}`;

  switch (params.action) {
    case "approve": {
      if (terminal) return { ok: false, error: `This request is already ${rr.status}.` };
      if (rr.eligibility !== "eligible" && !params.overrideConfirmed) {
        return { ok: false, error: "Policy check did not pass. Confirm the override to approve anyway." };
      }
      if (rr.eligibility !== "eligible" && !params.note?.trim()) {
        return { ok: false, error: "An override note is required when approving outside policy." };
      }
      nextStatus = "approved";
      break;
    }
    case "reject": {
      if (terminal) return { ok: false, error: `This request is already ${rr.status}.` };
      const reason = params.rejectionReason?.trim() ?? "";
      if (reason.length < 3) return { ok: false, error: "A rejection reason is required." };
      nextStatus = "rejected";
      break;
    }
    case "request_info": {
      if (terminal) return { ok: false, error: `This request is already ${rr.status}.` };
      if (!params.note?.trim()) return { ok: false, error: "Describe what information you need from the customer." };
      nextStatus = "under_review";
      break;
    }
    case "mark_pickup": {
      if (rr.status !== "approved") return { ok: false, error: "Only approved returns can move to pickup." };
      nextStatus = "pickup_pending";
      break;
    }
    case "mark_completed": {
      if (!["approved", "pickup_pending"].includes(rr.status)) return { ok: false, error: "Only approved returns can be completed." };
      nextStatus = "completed";
      break;
    }
  }

  await db
    .update(returnRequests)
    .set({
      status: nextStatus,
      decidedAt: now,
      decidedBy: params.actorUserId,
      decisionNote: params.note?.trim() || null,
      rejectionReason: params.action === "reject" ? params.rejectionReason!.trim() : rr.rejectionReason,
      completedAt: nextStatus === "completed" ? now : rr.completedAt,
      updatedAt: now,
    })
    .where(and(eq(returnRequests.id, rr.id), eq(returnRequests.storeId, params.storeId)));

  await logActivity({
    storeId: params.storeId,
    actorType: "merchant",
    actorId: params.actorUserId,
    action: `return.${params.action}`,
    entityType: "return_request",
    entityId: rr.id,
    metadata: {
      from: rr.status,
      to: nextStatus,
      note: params.note ?? null,
      rejectionReason: params.rejectionReason ?? null,
      policyEligibility: rr.eligibility,
      overridden: rr.eligibility !== "eligible",
    },
  });

  // Customer notifications are sent only after the decision is durably saved.
  const label = `RET-${rr.displayNumber}`;
  const lang = "en" as const;
  if (params.action === "approve") customerText = render(TEMPLATES.statusDecision.approved, lang, { rr: label });
  if (params.action === "reject") customerText = render(TEMPLATES.statusDecision.rejected, lang, { rr: label, reason: params.rejectionReason!.trim() });
  if (params.action === "request_info") customerText = render(TEMPLATES.statusDecision.more_info, lang, { rr: label, reason: params.note!.trim() });

  if (customerText && rr.customerPhone) {
    await sendCustomerMessage({
      storeId: params.storeId,
      phone: rr.customerPhone,
      text: customerText,
      idempotencyKey: `${idemKey}`,
      senderType: "system",
      conversationId: rr.conversationId ?? undefined,
    });
  }
  await refreshAnalytics(params.storeId, new Date());
  return { ok: true, status: nextStatus };
}

// ---------------------------------------------------------------------------
// Listing, detail, and export
// ---------------------------------------------------------------------------

export type ReturnFilters = {
  q?: string;
  status?: string;
  eligibility?: string;
  reason?: string;
  from?: string;
  to?: string;
  sort?: "newest" | "oldest" | "order" | "status";
  page?: number;
  pageSize?: number;
};

function buildWhere(storeId: string, f: ReturnFilters): SQL[] {
  const conds: SQL[] = [eq(returnRequests.storeId, storeId)];
  if (f.q) {
    const like = `%${f.q.replace(/[%_]/g, "")}%`;
    conds.push(
      or(
        ilike(returnRequests.orderName, like),
        ilike(returnRequests.customerName, like),
        ilike(returnRequests.customerPhone, like),
        sql`('RET-' || ${returnRequests.displayNumber}::text) ILIKE ${like}`,
      )!,
    );
  }
  if (f.status === "needs_review") conds.push(inArray(returnRequests.status, REVIEW_STATUSES));
  else if (f.status && f.status !== "all") conds.push(eq(returnRequests.status, f.status));
  if (f.eligibility && f.eligibility !== "all") conds.push(eq(returnRequests.eligibility, f.eligibility));
  if (f.reason && f.reason !== "all") conds.push(eq(returnRequests.reasonCategory, f.reason));
  if (f.from && /^\d{4}-\d{2}-\d{2}$/.test(f.from)) {
    const from = new Date(f.from + "T00:00:00.000Z");
    if (Number.isFinite(from.getTime())) conds.push(gte(returnRequests.requestedAt, from));
  }
  if (f.to && /^\d{4}-\d{2}-\d{2}$/.test(f.to)) {
    const to = new Date(f.to + "T23:59:59.999Z");
    if (Number.isFinite(to.getTime())) conds.push(lte(returnRequests.requestedAt, to));
  }
  return conds;
}

export async function listReturns(storeId: string, f: ReturnFilters) {
  const pageSize = Math.min(Math.max(f.pageSize ?? 15, 5), 100);
  const where = and(...buildWhere(storeId, f));
  const [{ total }] = await db.select({ total: count() }).from(returnRequests).where(where);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const requestedPage = Number.isSafeInteger(f.page) ? f.page! : 1;
  const page = Math.min(Math.max(requestedPage, 1), pages);
  const orderBy =
    f.sort === "oldest" ? returnRequests.requestedAt
    : f.sort === "order" ? returnRequests.orderName
    : f.sort === "status" ? returnRequests.status
    : desc(returnRequests.requestedAt);

  const rows = await db
    .select({
      id: returnRequests.id,
      displayNumber: returnRequests.displayNumber,
      orderName: returnRequests.orderName,
      customerName: returnRequests.customerName,
      customerPhone: returnRequests.customerPhone,
      reasonCategory: returnRequests.reasonCategory,
      status: returnRequests.status,
      eligibility: returnRequests.eligibility,
      requestedAt: returnRequests.requestedAt,
      productTitle: sql<string | null>`(select ri.product_title from return_items ri where ri.return_request_id = ${returnRequests.id} and ri.store_id = ${returnRequests.storeId} order by ri.created_at limit 1)`,
    })
    .from(returnRequests)
    .where(where)
    .orderBy(orderBy as never)
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  return { rows, total, page, pageSize, pages };
}

export async function exportReturnsCsv(storeId: string, f: ReturnFilters): Promise<string> {
  const rows = await db
    .select({
      rr: returnRequests,
      productTitle: sql<string | null>`(select ri.product_title from return_items ri where ri.return_request_id = ${returnRequests.id} and ri.store_id = ${returnRequests.storeId} order by ri.created_at limit 1)`,
    })
    .from(returnRequests)
    .where(and(...buildWhere(storeId, f)))
    .orderBy(desc(returnRequests.requestedAt))
    .limit(5000);
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const header = ["Return ID", "Order", "Customer", "Phone", "Product", "Reason", "Requested At", "Eligibility", "Status", "Decision Note"];
  const lines = rows.map(({ rr, productTitle }) =>
    [
      `RET-${rr.displayNumber}`, rr.orderName, rr.customerName, rr.customerPhone, productTitle, rr.reasonCategory,
      rr.requestedAt.toISOString(), rr.eligibility, rr.status, rr.decisionNote ?? rr.rejectionReason,
    ].map(esc).join(","),
  );
  return [header.map(esc).join(","), ...lines].join("\n");
}

export async function getReturnDetail(storeId: string, id: string) {
  const [rr] = await db
    .select()
    .from(returnRequests)
    .where(and(eq(returnRequests.id, id), eq(returnRequests.storeId, storeId)))
    .limit(1);
  if (!rr) return null;
  const [order] = rr.orderId ? await db.select().from(orders).where(and(eq(orders.id, rr.orderId), eq(orders.storeId, storeId))).limit(1) : [null];
  const [customer] = rr.customerId ? await db.select().from(customers).where(and(eq(customers.id, rr.customerId), eq(customers.storeId, storeId))).limit(1) : [null];
  const items = await db.select().from(returnItems).where(and(eq(returnItems.returnRequestId, rr.id), eq(returnItems.storeId, storeId)));
  const evidence = await db
    .select({ id: returnEvidence.id, mimeType: returnEvidence.mimeType, sizeBytes: returnEvidence.sizeBytes, createdAt: returnEvidence.createdAt })
    .from(returnEvidence)
    .where(and(eq(returnEvidence.returnRequestId, rr.id), eq(returnEvidence.storeId, storeId)));
  const activity = await db
    .select()
    .from(activityLogs)
    .where(and(eq(activityLogs.storeId, storeId), eq(activityLogs.entityType, "return_request"), eq(activityLogs.entityId, rr.id)))
    .orderBy(desc(activityLogs.createdAt))
    .limit(100);
  return { rr, order: order ?? null, customer: customer ?? null, items, evidence, activity };
}

/** Recompute the daily snapshot for a store from source rows (never from estimates). */
export async function refreshAnalytics(storeId: string, when: Date) {
  const day = when.toISOString().slice(0, 10);
  const start = new Date(`${day}T00:00:00Z`);
  const end = new Date(`${day}T23:59:59.999Z`);
  const rows = await db
    .select({ status: returnRequests.status, eligibility: returnRequests.eligibility, reason: returnRequests.reasonCategory })
    .from(returnRequests)
    .where(and(eq(returnRequests.storeId, storeId), gte(returnRequests.requestedAt, start), lte(returnRequests.requestedAt, end)));
  const reasons: Record<string, number> = {};
  const c = { eligible: 0, ineligible: 0, manual: 0, approved: 0, rejected: 0, pending: 0 };
  for (const r of rows) {
    if (r.reason) reasons[r.reason] = (reasons[r.reason] ?? 0) + 1;
    if (r.eligibility === "eligible") c.eligible++;
    if (r.eligibility === "ineligible") c.ineligible++;
    if (r.eligibility === "manual_review") c.manual++;
    if (r.status === "approved" || r.status === "pickup_pending" || r.status === "completed") c.approved++;
    if (r.status === "rejected") c.rejected++;
    if (["new", "under_review", "pending_approval"].includes(r.status)) c.pending++;
  }
  await db
    .insert(returnAnalytics)
    .values({
      storeId, day, totalRequests: rows.length, eligibleCount: c.eligible, ineligibleCount: c.ineligible,
      manualReviewCount: c.manual, approvedCount: c.approved, rejectedCount: c.rejected, pendingCount: c.pending,
      reasonCounts: reasons, updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [returnAnalytics.storeId, returnAnalytics.day],
      set: {
        totalRequests: rows.length, eligibleCount: c.eligible, ineligibleCount: c.ineligible,
        manualReviewCount: c.manual, approvedCount: c.approved, rejectedCount: c.rejected, pendingCount: c.pending,
        reasonCounts: reasons, updatedAt: new Date(),
      },
    });
}
