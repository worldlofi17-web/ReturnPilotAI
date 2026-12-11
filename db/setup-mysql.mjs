import "dotenv/config";
import { readFile } from "node:fs/promises";
import { createConnection } from "mysql2/promise";

const url = new URL(process.env.DATABASE_URL ?? "");
const database = decodeURIComponent(url.pathname.slice(1));
if (url.protocol !== "mysql:" || !/^[a-zA-Z0-9_]+$/.test(database)) {
  throw new Error("Set DATABASE_URL to a MySQL URL with a database name.");
}
const connection = await createConnection({
  host: url.hostname,
  allowPublicKeyRetrieval: url.hostname === "127.0.0.1" || url.hostname === "localhost",
  port: Number(url.port || 3306),
  user: decodeURIComponent(url.username),
  password: decodeURIComponent(url.password),
});
try {
  const name = connection.escapeId(database);
  await connection.query("CREATE DATABASE IF NOT EXISTS " + name + " CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci");
  await connection.query("USE " + name);
  const schema = await readFile(new URL("./mysql.sql", import.meta.url), "utf8");
  const statements = schema.split(";").map((statement) => statement.trim()).filter(Boolean);
  for (const statement of statements) await connection.query(statement);
  const columns = [
    ["oauth_states", "oauth_app"],
    ["shopify_connections", "oauth_app"],
    ["shopify_connections", "token_refresh"],
    ["whatsapp_connections", "webhook_auth"],
  ];
  columns.push(["return_evidence", "content", "LONGBLOB"]);
  for (const [table, column, type = "JSON"] of columns) {
    const [[existing]] = await connection.query(
      "SELECT COUNT(*) AS found FROM information_schema.columns WHERE table_schema = ? AND table_name = ? AND column_name = ?",
      [database, table, column],
    );
    if (!existing.found) await connection.query("ALTER TABLE " + connection.escapeId(table) + " ADD COLUMN " + connection.escapeId(column) + " " + type);
  }
  const [[result]] = await connection.query("SELECT COUNT(*) AS tables_found FROM information_schema.tables WHERE table_schema = ?", [database]);
  console.log("MySQL database " + database + " is ready (" + result.tables_found + " tables).");
} finally {
  await connection.end();
}
