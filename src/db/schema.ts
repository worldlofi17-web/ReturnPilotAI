import {
  bigserial,
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * ReturnPilot AI – database schema.
 *
 * Tenancy model: every merchant-owned row carries `store_id`. Application code
 * always scopes queries by the store resolved from the authenticated session,
 * and Row Level Security (see db/rls.sql) enforces the same boundary in
 * Supabase/PostgREST deployments.
 */

const evidenceBytes = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

const pk = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const storeRef = () => uuid("store_id").notNull();

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export const profiles = pgTable("profiles", {
  id: pk(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  fullName: text("full_name").notNull(),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: pk(),
    userId: uuid("user_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const authTokens = pgTable(
  "auth_tokens",
  {
    id: pk(),
    userId: uuid("user_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
    type: text("type").notNull(), // verify_email | reset_password
    tokenHash: text("token_hash").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("auth_tokens_user_idx").on(t.userId, t.type)],
);

// ---------------------------------------------------------------------------
// Tenancy
// ---------------------------------------------------------------------------

export const stores = pgTable(
  "stores",
  {
    id: pk(),
    ownerId: uuid("owner_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    currency: text("currency").notNull().default("USD"),
    timezone: text("timezone").notNull().default("UTC"),
    isDemo: boolean("is_demo").notNull().default(false),
    // Notification and assistant preferences (validated in lib/validation).
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("stores_owner_idx").on(t.ownerId)],
);

type ShopifyAppCredentials = { clientId: string; secretEncrypted: string };
type ShopifyTokenRefresh = { refreshTokenEncrypted: string; expiresAt: number };

export const shopifyConnections = pgTable(
  "shopify_connections",
  {
    id: pk(),
    storeId: uuid("store_id").notNull().unique().references(() => stores.id, { onDelete: "cascade" }),
    shopDomain: text("shop_domain").notNull().unique(),
    oauthApp: jsonb("oauth_app").$type<ShopifyAppCredentials>(),
    tokenRefresh: jsonb("token_refresh").$type<ShopifyTokenRefresh>(),
    // AES-256-GCM encrypted Admin API access token. Never returned to the browser.
    accessTokenEncrypted: text("access_token_encrypted"),
    scopes: text("scopes").notNull().default(""),
    status: text("status").notNull().default("connected"), // connected | revoked | error | uninstalled
    shopName: text("shop_name"),
    shopEmail: text("shop_email"),
    currencyCode: text("currency_code"),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    lastSyncedAt: timestamp("last_synced_at", { withTimezone: true }),
    lastError: text("last_error"),
    webhooksRegisteredAt: timestamp("webhooks_registered_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
);

export const oauthStates = pgTable(
  "oauth_states",
  {
    state: text("state").primaryKey(),
    storeId: uuid("store_id").notNull().references(() => stores.id, { onDelete: "cascade" }),
    userId: uuid("user_id").notNull().references(() => profiles.id, { onDelete: "cascade" }),
    shopDomain: text("shop_domain").notNull(),
    oauthApp: jsonb("oauth_app").$type<ShopifyAppCredentials>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
);

export const whatsappConnections = pgTable(
  "whatsapp_connections",
  {
    id: pk(),
    storeId: uuid("store_id").notNull().unique().references(() => stores.id, { onDelete: "cascade" }),
    phoneNumberId: text("phone_number_id").notNull().unique(),
    businessAccountId: text("business_account_id").notNull(),
    displayPhoneNumber: text("display_phone_number"),
    accessTokenEncrypted: text("access_token_encrypted").notNull(),
    webhookAuth: jsonb("webhook_auth").$type<{ appSecretEncrypted: string; verifyTokenEncrypted: string }>(),
    status: text("status").notNull().default("connected"), // connected | error
    lastError: text("last_error"),
    lastVerifiedAt: timestamp("last_verified_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
);

// ---------------------------------------------------------------------------
// Commerce data (synced from Shopify)
// ---------------------------------------------------------------------------

export const customers = pgTable(
  "customers",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    shopifyCustomerId: text("shopify_customer_id"),
    email: text("email"),
    phone: text("phone"), // normalized digits only, e.g. 919876543210
    firstName: text("first_name"),
    lastName: text("last_name"),
    ordersCount: integer("orders_count").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("customers_store_shopify_uidx").on(t.storeId, t.shopifyCustomerId),
    index("customers_store_phone_idx").on(t.storeId, t.phone),
  ],
);

export const products = pgTable(
  "products",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    shopifyProductId: text("shopify_product_id").notNull(),
    title: text("title").notNull(),
    handle: text("handle"),
    productType: text("product_type").notNull().default(""),
    vendor: text("vendor"),
    tags: text("tags").array().notNull().default([]),
    status: text("status").notNull().default("ACTIVE"),
    imageUrl: text("image_url"),
    variants: jsonb("variants").$type<Array<{ id: string; title: string; sku: string | null; price: string | null }>>().notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("products_store_shopify_uidx").on(t.storeId, t.shopifyProductId)],
);

export const orders = pgTable(
  "orders",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    shopifyOrderId: text("shopify_order_id").notNull(),
    name: text("name").notNull(), // e.g. "#1024"
    orderNumber: text("order_number").notNull(), // digits only, e.g. "1024"
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    customerName: text("customer_name"),
    email: text("email"),
    phone: text("phone"), // normalized
    financialStatus: text("financial_status"),
    fulfillmentStatus: text("fulfillment_status"),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    fulfilledAt: timestamp("fulfilled_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    orderCreatedAt: timestamp("order_created_at", { withTimezone: true }).notNull(),
    totalAmount: numeric("total_amount", { precision: 12, scale: 2 }),
    currency: text("currency"),
    lineItems: jsonb("line_items")
      .$type<Array<{
        id: string;
        productId: string | null;
        title: string;
        variantTitle: string | null;
        sku: string | null;
        quantity: number;
        price: string | null;
        productType: string | null;
        tags: string[];
      }>>()
      .notNull()
      .default([]),
    shopifyUpdatedAt: timestamp("shopify_updated_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("orders_store_shopify_uidx").on(t.storeId, t.shopifyOrderId),
    uniqueIndex("orders_store_name_uidx").on(t.storeId, t.name),
    index("orders_store_number_idx").on(t.storeId, t.orderNumber),
    index("orders_store_phone_idx").on(t.storeId, t.phone),
  ],
);

// ---------------------------------------------------------------------------
// Return policy
// ---------------------------------------------------------------------------

export const returnPolicies = pgTable(
  "return_policies",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isActive: boolean("is_active").notNull().default(true),
    returnWindowDays: integer("return_window_days").notNull().default(7),
    eligibleProductTypes: text("eligible_product_types").array().notNull().default([]),
    nonReturnableProductTypes: text("non_returnable_product_types").array().notNull().default([]),
    nonReturnableTags: text("non_returnable_tags").array().notNull().default([]),
    finalSaleTags: text("final_sale_tags").array().notNull().default([]),
    requiresUnused: boolean("requires_unused").notNull().default(true),
    requiresOriginalPackaging: boolean("requires_original_packaging").notNull().default(true),
    requiresPhotoEvidence: boolean("requires_photo_evidence").notNull().default(false),
    photoRequiredReasons: text("photo_required_reasons").array().notNull().default([]),
    notes: text("notes"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("return_policies_store_idx").on(t.storeId, t.isActive)],
);

// ---------------------------------------------------------------------------
// Conversations & returns
// ---------------------------------------------------------------------------

export const conversations = pgTable(
  "conversations",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    customerPhone: text("customer_phone").notNull(),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    customerName: text("customer_name"),
    state: text("state").notNull().default("greeting"),
    language: text("language").notNull().default("en"),
    // Structured conversation memory: verified order id, collected reason, asked questions, etc.
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("open"), // open | escalated | closed
    needsAttention: boolean("needs_attention").notNull().default(false),
    lastInboundAt: timestamp("last_inbound_at", { withTimezone: true }),
    lastMessageAt: timestamp("last_message_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("conversations_store_phone_uidx").on(t.storeId, t.customerPhone)],
);

export const returnRequests = pgTable(
  "return_requests",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    displayNumber: bigserial("display_number", { mode: "number" }).notNull().unique(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    orderName: text("order_name").notNull(),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    customerName: text("customer_name"),
    customerPhone: text("customer_phone"),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    policyId: uuid("policy_id").references(() => returnPolicies.id, { onDelete: "set null" }),
    // Lifecycle: new | under_review | pending_approval | approved | rejected | pickup_pending | completed
    status: text("status").notNull().default("new"),
    // Deterministic policy outcome: eligible | ineligible | manual_review
    eligibility: text("eligibility").notNull().default("manual_review"),
    reasonCategory: text("reason_category"), // wrong_size | damaged | wrong_product | quality_issue | not_as_described | no_longer_needed | other
    reasonText: text("reason_text"),
    idempotencyKey: text("idempotency_key").unique(),
    aiSummary: text("ai_summary"),
    aiClassification: jsonb("ai_classification").$type<Record<string, unknown>>(),
    policyEvaluation: jsonb("policy_evaluation").$type<{
      decision: "eligible" | "ineligible" | "manual_review";
      checks: Array<{ rule: string; result: "pass" | "fail" | "review"; message: string }>;
    }>(),
    decisionNote: text("decision_note"),
    rejectionReason: text("rejection_reason"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: uuid("decided_by").references(() => profiles.id, { onDelete: "set null" }),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("return_requests_store_status_idx").on(t.storeId, t.status),
    index("return_requests_store_requested_idx").on(t.storeId, t.requestedAt),
    index("return_requests_order_idx").on(t.orderId),
  ],
);

export const returnItems = pgTable(
  "return_items",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    returnRequestId: uuid("return_request_id").notNull().references(() => returnRequests.id, { onDelete: "cascade" }),
    lineItemId: text("line_item_id"),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    productTitle: text("product_title").notNull(),
    variantTitle: text("variant_title"),
    sku: text("sku"),
    quantity: integer("quantity").notNull().default(1),
    reasonCategory: text("reason_category"),
    reasonText: text("reason_text"),
    createdAt: createdAt(),
  },
  (t) => [index("return_items_request_idx").on(t.returnRequestId), index("return_items_product_idx").on(t.productId)],
);

export const returnEvidence = pgTable(
  "return_evidence",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "cascade" }),
    returnRequestId: uuid("return_request_id").references(() => returnRequests.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("photo"),
    storagePath: text("storage_path").notNull(), // legacy local paths and stable media keys
    content: evidenceBytes("content"),
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    source: text("source").notNull().default("whatsapp"),
    whatsappMediaId: text("whatsapp_media_id"),
    createdAt: createdAt(),
  },
  (t) => [index("return_evidence_request_idx").on(t.returnRequestId), index("return_evidence_store_idx").on(t.storeId)],
);

export const messages = pgTable(
  "messages",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").notNull().references(() => conversations.id, { onDelete: "cascade" }),
    direction: text("direction").notNull(), // inbound | outbound
    senderType: text("sender_type").notNull(), // customer | ai | merchant | system
    type: text("type").notNull().default("text"), // text | image | template | system
    body: text("body"),
    waMessageId: text("wa_message_id").unique(),
    idempotencyKey: text("idempotency_key").unique(),
    evidenceId: uuid("evidence_id").references(() => returnEvidence.id, { onDelete: "set null" }),
    deliveryStatus: text("delivery_status").notNull().default("received"), // received | queued | sent | delivered | read | failed
    errorMessage: text("error_message"),
    raw: jsonb("raw").$type<Record<string, unknown>>(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

// ---------------------------------------------------------------------------
// Operations
// ---------------------------------------------------------------------------

export const notifications = pgTable(
  "notifications",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    recipientId: uuid("recipient_id").references(() => profiles.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    channel: text("channel").notNull().default("in_app"), // in_app | whatsapp
    title: text("title").notNull(),
    body: text("body").notNull(),
    link: text("link"),
    readAt: timestamp("read_at", { withTimezone: true }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("notifications_store_idx").on(t.storeId, t.createdAt)],
);

export const returnAnalytics = pgTable(
  "return_analytics",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    totalRequests: integer("total_requests").notNull().default(0),
    eligibleCount: integer("eligible_count").notNull().default(0),
    ineligibleCount: integer("ineligible_count").notNull().default(0),
    manualReviewCount: integer("manual_review_count").notNull().default(0),
    approvedCount: integer("approved_count").notNull().default(0),
    rejectedCount: integer("rejected_count").notNull().default(0),
    pendingCount: integer("pending_count").notNull().default(0),
    reasonCounts: jsonb("reason_counts").$type<Record<string, number>>().notNull().default({}),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("return_analytics_store_day_uidx").on(t.storeId, t.day)],
);

export const activityLogs = pgTable(
  "activity_logs",
  {
    id: pk(),
    storeId: storeRef().references(() => stores.id, { onDelete: "cascade" }),
    actorType: text("actor_type").notNull(), // merchant | system | customer | ai | shopify | whatsapp
    actorId: text("actor_id"),
    action: text("action").notNull(),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    index("activity_logs_store_idx").on(t.storeId, t.createdAt),
    index("activity_logs_entity_idx").on(t.entityType, t.entityId),
  ],
);

export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: pk(),
    source: text("source").notNull(), // shopify | whatsapp
    externalId: text("external_id").notNull(), // X-Shopify-Webhook-Id or WhatsApp wamid
    topic: text("topic"),
    storeId: uuid("store_id").references(() => stores.id, { onDelete: "set null" }),
    status: text("status").notNull().default("processing"), // processing | processed | failed
    error: text("error"),
    createdAt: createdAt(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("webhook_events_source_external_uidx").on(t.source, t.externalId)],
);

export type Store = typeof stores.$inferSelect;
export type ReturnRequest = typeof returnRequests.$inferSelect;
export type Order = typeof orders.$inferSelect;
export type ReturnPolicy = typeof returnPolicies.$inferSelect;
export type Conversation = typeof conversations.$inferSelect;
