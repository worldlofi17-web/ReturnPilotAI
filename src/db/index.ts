import { lookup } from "node:dns";
import { Socket, type LookupFunction } from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { LocalMysqlPool } from "./mysql";

const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL is required");
}

const neonLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, options, (error, address, family) => {
    if (!error || error.code !== "ENOTFOUND") {
      callback(error, address, family);
      return;
    }
    const query = new URLSearchParams({ name: hostname, type: "A" });
    void fetch("https://cloudflare-dns.com/dns-query?" + query, {
      headers: { Accept: "application/dns-json" },
      signal: AbortSignal.timeout(4000),
    }).then(async (response) => {
      if (!response.ok) throw error;
      const result = await response.json() as { Answer?: Array<{ type: number; data: string }> };
      const addresses = result.Answer?.filter(({ type }) => type === 1)
        .map(({ data }) => ({ address: data, family: 4 })) ?? [];
      if (!addresses.length) throw error;
      if (options.all) callback(null, addresses);
      else callback(null, addresses[0].address, 4);
    }).catch(() => callback(error, "", 0));
  });
};

function createNeonSocket() {
  const socket = new Socket();
  const connect = socket.connect.bind(socket);
  // Keep the original host for PostgreSQL TLS and Neon endpoint routing.
  socket.connect = ((port: number, host: string) =>
    connect({ port, host, family: 4, lookup: neonLookup })) as typeof socket.connect;
  return socket;
}

const useNeonDnsFallback = process.env.NEON_DNS_FALLBACK === "1" &&
  new URL(databaseUrl).hostname.endsWith(".neon.tech");
const postgresConfig = {
  connectionString: databaseUrl,
  ...(useNeonDnsFallback ? { stream: createNeonSocket, connectionTimeoutMillis: 15_000 } : {}),
};

const globalForDb = globalThis as typeof globalThis & {
  __returnPilotDb?: { url: string; pool: Pool | LocalMysqlPool };
};

export const pool =
  globalForDb.__returnPilotDb?.url === databaseUrl
    ? globalForDb.__returnPilotDb.pool
    : databaseUrl.startsWith("mysql:")
      ? new LocalMysqlPool(databaseUrl)
      : new Pool(postgresConfig);

if (process.env.NODE_ENV !== "production") {
  globalForDb.__returnPilotDb = { url: databaseUrl, pool };
}

// Drizzle's Postgres session uses query(), connect(), and release(). The local
// MySQL adapter implements that subset, including transaction connections.
export const db = drizzle(pool as Pool);
