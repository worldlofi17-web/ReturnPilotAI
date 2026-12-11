import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { customers, orders, products, shopifyConnections } from "@/db/schema";
import { normalizeShopifyPhone } from "@/lib/phone";
import { getActiveShopifyConnection, shopifyGraphQL, type ShopConnection } from "@/lib/shopify/client";

// ---------------------------------------------------------------------------
// GraphQL documents – request only the fields ReturnPilot needs.
// ---------------------------------------------------------------------------

const PRODUCT_FIELDS = `
  id title handle productType vendor tags status
  featuredMedia { preview { image { url } } }
  variants(first: 50) { nodes { id title sku price } }
`;

const ORDER_FIELDS = `
  id name createdAt updatedAt cancelledAt
  displayFinancialStatus displayFulfillmentStatus
  email phone
  currentTotalPriceSet { shopMoney { amount currencyCode } }
  customer { id email firstName lastName phone }
  shippingAddress { phone countryCodeV2 }
  billingAddress { phone countryCodeV2 }
  fulfillments(first: 10) { status createdAt deliveredAt updatedAt }
  lineItems(first: 50) {
    nodes {
      id title variantTitle sku quantity
      originalUnitPriceSet { shopMoney { amount } }
      product { id productType tags }
    }
  }
`;

const PRODUCTS_PAGE = `
  query Products($cursor: String) {
    products(first: 50, after: $cursor) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PRODUCT_FIELDS} }
    }
  }
`;

const ORDERS_PAGE = `
  query Orders($cursor: String, $query: String) {
    orders(first: 50, after: $cursor, query: $query, sortKey: UPDATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes { ${ORDER_FIELDS} }
    }
  }
`;

const SINGLE_ORDER = `query One($id: ID!) { node(id: $id) { ... on Order { ${ORDER_FIELDS} } } }`;
const SINGLE_PRODUCT = `query OneProduct($id: ID!) { node(id: $id) { ... on Product { ${PRODUCT_FIELDS} } } }`;

// Shapes returned by Shopify (subset)
type GqlProduct = {
  id: string; title: string; handle: string | null; productType: string | null; vendor: string | null;
  tags: string[]; status: string; featuredMedia: { preview?: { image?: { url?: string } } } | null;
  variants: { nodes: Array<{ id: string; title: string; sku: string | null; price: string | null }> };
};

type GqlOrder = {
  id: string; name: string; createdAt: string; updatedAt: string; cancelledAt: string | null;
  displayFinancialStatus: string | null; displayFulfillmentStatus: string | null;
  email: string | null; phone: string | null;
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  customer: { id: string; email: string | null; firstName: string | null; lastName: string | null; phone: string | null } | null;
  shippingAddress: { phone: string | null; countryCodeV2: string | null } | null;
  billingAddress?: { phone: string | null; countryCodeV2: string | null } | null;
  fulfillments: Array<{ status: string; createdAt: string; deliveredAt: string | null; updatedAt: string }>;
  lineItems: { nodes: Array<{
    id: string; title: string; variantTitle: string | null; sku: string | null; quantity: number;
    originalUnitPriceSet: { shopMoney: { amount: string } } | null;
    product: { id: string; productType: string | null; tags: string[] } | null;
  }> };
};

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] };

// ---------------------------------------------------------------------------
// Mapping (Shopify → ReturnPilot rows). Single source of truth for both sync
// and webhooks, so duplicate or out-of-order deliveries converge to the same row.
// ---------------------------------------------------------------------------

export function mapProduct(storeId: string, p: GqlProduct) {
  return {
    storeId,
    shopifyProductId: p.id,
    title: p.title,
    handle: p.handle,
    productType: p.productType ?? "",
    vendor: p.vendor,
    tags: p.tags ?? [],
    status: p.status,
    imageUrl: p.featuredMedia?.preview?.image?.url ?? null,
    variants: (p.variants?.nodes ?? []).map((v) => ({ id: v.id, title: v.title, sku: v.sku, price: v.price })),
    updatedAt: new Date(),
  };
}

function orderNumberFromName(name: string): string {
  return name.replace(/\D/g, "");
}

export async function upsertOrder(storeId: string, o: GqlOrder): Promise<string> {
  let customerId: string | null = null;
  const shippingPhone = normalizeShopifyPhone(o.shippingAddress?.phone, o.shippingAddress?.countryCodeV2);
  const billingPhone = normalizeShopifyPhone(o.billingAddress?.phone, o.billingAddress?.countryCodeV2);
  const orderCountry = o.shippingAddress?.countryCodeV2 ?? o.billingAddress?.countryCodeV2;
  const contactPhone = normalizeShopifyPhone(o.phone, orderCountry);
  const customerPhone = normalizeShopifyPhone(o.customer?.phone, orderCountry);
  const orderPhone = contactPhone ?? shippingPhone ?? billingPhone ?? customerPhone;

  if (o.customer) {
    const [c] = await db
      .insert(customers)
      .values({
        storeId,
        shopifyCustomerId: o.customer.id,
        email: o.customer.email?.toLowerCase() ?? null,
        phone: customerPhone ?? orderPhone,
        firstName: o.customer.firstName,
        lastName: o.customer.lastName,
      })
      .onConflictDoUpdate({
        target: [customers.storeId, customers.shopifyCustomerId],
        set: {
          email: o.customer.email?.toLowerCase() ?? null,
          phone: customerPhone ?? orderPhone,
          firstName: o.customer.firstName,
          lastName: o.customer.lastName,
          updatedAt: new Date(),
        },
      })
      .returning({ id: customers.id });
    customerId = c.id;
  }

  const fulfilledDates = o.fulfillments.map((f) => f.createdAt).sort();
  const deliveredDates = o.fulfillments.map((f) => f.deliveredAt).filter((d): d is string => Boolean(d)).sort();
  const deliveredAt = deliveredDates.length ? new Date(deliveredDates[deliveredDates.length - 1]) : null;
  const fulfilledAt = fulfilledDates.length ? new Date(fulfilledDates[0]) : null;

  const values = {
    storeId,
    shopifyOrderId: o.id,
    name: o.name,
    orderNumber: orderNumberFromName(o.name),
    customerId,
    customerName: [o.customer?.firstName, o.customer?.lastName].filter(Boolean).join(" ") || null,
    email: (o.email ?? o.customer?.email ?? null)?.toLowerCase() ?? null,
    phone: orderPhone,
    financialStatus: o.displayFinancialStatus,
    fulfillmentStatus: o.displayFulfillmentStatus,
    cancelledAt: o.cancelledAt ? new Date(o.cancelledAt) : null,
    fulfilledAt,
    deliveredAt,
    orderCreatedAt: new Date(o.createdAt),
    totalAmount: o.currentTotalPriceSet?.shopMoney.amount ?? null,
    currency: o.currentTotalPriceSet?.shopMoney.currencyCode ?? null,
    lineItems: o.lineItems.nodes.map((li) => ({
      id: li.id,
      productId: li.product?.id ?? null,
      title: li.title,
      variantTitle: li.variantTitle,
      sku: li.sku,
      quantity: li.quantity,
      price: li.originalUnitPriceSet?.shopMoney.amount ?? null,
      productType: li.product?.productType ?? null,
      tags: li.product?.tags ?? [],
    })),
    shopifyUpdatedAt: new Date(o.updatedAt),
    updatedAt: new Date(),
  };

  // Ignore stale webhook/sync payloads: only overwrite when the incoming copy is newer.
  await db
    .insert(orders)
    .values(values)
    .onConflictDoUpdate({
      target: [orders.storeId, orders.shopifyOrderId],
      set: { ...values, storeId: undefined as never, shopifyOrderId: undefined as never },
      setWhere: sql`${orders.shopifyUpdatedAt} IS NULL OR ${orders.shopifyUpdatedAt} <= excluded.shopify_updated_at`,
    });

  if (customerId) {
    await db
      .update(customers)
      .set({
        ordersCount: sql`(select count(*)::int from ${orders} where ${orders.customerId} = ${customerId})`,
      })
      .where(eq(customers.id, customerId));
  }
  return o.id;
}

export async function upsertProduct(storeId: string, p: GqlProduct) {
  const values = mapProduct(storeId, p);
  await db
    .insert(products)
    .values(values)
    .onConflictDoUpdate({
      target: [products.storeId, products.shopifyProductId],
      set: {
        title: values.title,
        handle: values.handle,
        productType: values.productType,
        vendor: values.vendor,
        tags: values.tags,
        status: values.status,
        imageUrl: values.imageUrl,
        variants: values.variants,
        updatedAt: new Date(),
      },
    });
}

// ---------------------------------------------------------------------------
// Full / incremental synchronization
// ---------------------------------------------------------------------------

export type SyncResult = { products: number; orders: number; durationMs: number };

async function paginate<T>(
  conn: ShopConnection,
  query: string,
  field: "products" | "orders",
  variables: Record<string, unknown>,
  onPage: (nodes: T[]) => Promise<void>,
  maxPages: number,
) {
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const data: Record<string, Page<T>> = await shopifyGraphQL<Record<string, Page<T>>>(conn, query, { ...variables, cursor });
    const connection: Page<T> = data[field];
    await onPage(connection.nodes);
    if (!connection.pageInfo.hasNextPage || !connection.pageInfo.endCursor) break;
    cursor = connection.pageInfo.endCursor;
  }
}

/**
 * Synchronizes products and orders. Orders are pulled incrementally using the
 * last successful sync timestamp (`updated_at`). Bounded pages keep a single
 * request within serverless time limits; call again to continue.
 */
export async function syncShopifyData(storeId: string, opts: { maxPages?: number; fullOrderHistory?: boolean } = {}): Promise<SyncResult> {
  const started = Date.now();
  const conn = await getActiveShopifyConnection(storeId);
  const [meta] = await db.select({ lastSyncedAt: shopifyConnections.lastSyncedAt }).from(shopifyConnections).where(eq(shopifyConnections.storeId, storeId));
  const maxPages = opts.maxPages ?? 20;

  let productCount = 0;
  let orderCount = 0;
  try {
    await paginate<GqlProduct>(conn, PRODUCTS_PAGE, "products", {}, async (nodes) => {
      for (const p of nodes) {
        await upsertProduct(storeId, p);
        productCount++;
      }
    }, maxPages);

    const since = !opts.fullOrderHistory && meta?.lastSyncedAt ? meta.lastSyncedAt.toISOString() : null;
    const orderQuery = since ? `updated_at:>='${since}'` : null;
    await paginate<GqlOrder>(conn, ORDERS_PAGE, "orders", { query: orderQuery }, async (nodes) => {
      for (const o of nodes) {
        await upsertOrder(storeId, o);
        orderCount++;
      }
    }, maxPages);

    await db
      .update(shopifyConnections)
      .set({ lastSyncedAt: new Date(started), lastError: null, updatedAt: new Date() })
      .where(eq(shopifyConnections.storeId, storeId));
  } catch (err) {
    await db
      .update(shopifyConnections)
      .set({ lastError: (err as Error).message.slice(0, 500), updatedAt: new Date() })
      .where(eq(shopifyConnections.storeId, storeId));
    throw err;
  }
  return { products: productCount, orders: orderCount, durationMs: Date.now() - started };
}

/** Fetch one order live from Shopify by name ("#1024") – used for order verification. */
export async function fetchOrderByName(conn: ShopConnection, name: string): Promise<GqlOrder | null> {
  const data = await shopifyGraphQL<{ orders: Page<GqlOrder> }>(conn, ORDERS_PAGE, {
    cursor: null,
    query: `name:${name.startsWith("#") ? name : `#${name}`}`,
  });
  const expectedName = name.startsWith("#") ? name : "#" + name;
  return data.orders.nodes.find((order) => order.name === expectedName) ?? null;
}

export async function fetchOrderById(conn: ShopConnection, gid: string): Promise<GqlOrder | null> {
  const data = await shopifyGraphQL<{ node: GqlOrder | null }>(conn, SINGLE_ORDER, { id: gid });
  return data.node;
}

export async function fetchProductById(conn: ShopConnection, gid: string): Promise<GqlProduct | null> {
  const data = await shopifyGraphQL<{ node: GqlProduct | null }>(conn, SINGLE_PRODUCT, { id: gid });
  return data.node;
}

export async function countStoreRecords(storeId: string) {
  const [r] = await db
    .select({
      orders: sql<number>`(select count(*)::int from ${orders} where ${eq(orders.storeId, storeId)})`,
      products: sql<number>`(select count(*)::int from ${products} where ${eq(products.storeId, storeId)})`,
      customers: sql<number>`(select count(*)::int from ${customers} where ${eq(customers.storeId, storeId)})`,
    })
    .from(shopifyConnections)
    .where(and(eq(shopifyConnections.storeId, storeId)))
    .limit(1);
  return r ?? { orders: 0, products: 0, customers: 0 };
}
