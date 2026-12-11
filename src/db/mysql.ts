import { randomUUID } from "node:crypto";
import { createPool, type PoolConnection, type ResultSetHeader, type RowDataPacket } from "mysql2/promise";

type PgQuery = string | { text: string; rowMode?: "array" };
type QueryResult = { rows: RowDataPacket[]; rowCount: number };

// MySQL is a local testing backend. Keep the app's Drizzle schema and Postgres
// behavior as the source of truth and translate the SQL shapes the app uses.
function mysqlSql(statement: string) {
  return statement
    .replace(/"(\w+)"/g, (_, name: string) => String.fromCharCode(96) + name + String.fromCharCode(96))
    .replace(/count\(\*\) filter \(where (.+?)\)(?=::int)/gi, "count(case when $1 then 1 end)")
    .replace(/to_char\((.+?) at time zone 'UTC', 'YYYY-MM(-DD)?'\)/gi, (_, column: string, day: string) => "date_format(" + column + ", '%Y-%m" + (day ? "-%d" : "") + "')")
    .replace(/\('RET-' \|\| (.+?)::text\)/gi, "concat('RET-', $1)")
    .replace(/(\S+)->0->>'price'/gi, "$1->>'$[0].price'")
    .replace(/\bli->>'(title|quantity)'/gi, "li.$1")
    .replace(/jsonb_array_elements\(orders\.line_items\) as li/gi, "json_table(orders.line_items, '$[*]' columns (title varchar(1024) path '$.title', quantity int path '$.quantity')) as li")
    .replace(/::(?:int|text)\b/gi, "")
    .replace(/\bilike\b/gi, "like");
}

async function run(connection: PoolConnection, statement: string, params: unknown[], arrayMode: boolean): Promise<QueryResult> {
  const values: unknown[] = [];
  const sql = mysqlSql(statement).replace(/\$(\d+)\b/g, (_, index: string) => {
    const value = params[Number(index) - 1];
    values.push(typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? new Date(value) : value);
    return "?";
  });
  const [result] = await connection.execute<RowDataPacket[] | ResultSetHeader>({ sql, rowsAsArray: arrayMode }, values as never[]);
  return Array.isArray(result) ? { rows: result, rowCount: result.length } : { rows: [], rowCount: result.affectedRows };
}

function isDuplicate(error: unknown): error is Error {
  return error instanceof Error && "code" in error && error.code === "ER_DUP_ENTRY";
}

class MysqlClient {
  private inTransaction = false;

  constructor(private readonly connection: PoolConnection) {}

  release() {
    this.connection.release();
  }

  private async atomic<T>(work: () => Promise<T>): Promise<T> {
    if (this.inTransaction) return work();
    await this.connection.beginTransaction();
    try {
      const result = await work();
      await this.connection.commit();
      return result;
    } catch (error) {
      await this.connection.rollback();
      throw error;
    }
  }

  async query(query: PgQuery, params: unknown[] = []): Promise<QueryResult> {
    const statement = typeof query === "string" ? query : query.text;
    const arrayMode = typeof query !== "string" && query.rowMode === "array";
    if (statement === "begin" || statement === "commit" || statement === "rollback") {
      await this.connection.query(statement);
      this.inTransaction = statement === "begin";
      return { rows: [], rowCount: 0 };
    }

    const [body, returning] = statement.split(" returning ");
    const [write, conflict] = body.split(" on conflict ");
    if (!returning && !conflict) return run(this.connection, write, params, arrayMode);

    return this.atomic(async () => {
      const insert = /^insert into ("[^"]+") \(([^)]+)\) values \(([^)]+)\)$/.exec(write);
      if (insert) {
        const [, table, columnList, valueList] = insert;
        const columns = columnList.split(", ");
        const values = valueList.split(", ");
        const bindings = [...params];
        const idIndex = columns.indexOf('"id"');
        if (returning && values[idIndex] === "default") {
          values[idIndex] = "$" + bindings.push(randomUUID());
        }
        const selectInserted = (condition: string) => run(this.connection, "select " + returning + " from " + table + " where " + condition, bindings, arrayMode);
        let result: QueryResult;
        try {
          result = await run(this.connection, "insert into " + table + " (" + columnList + ") values (" + values.join(", ") + ")", bindings, arrayMode);
        } catch (error) {
          if (!conflict || !isDuplicate(error)) throw error;
          if (conflict === "do nothing") return { rows: [], rowCount: 0 };
          const target = /^\(([^)]+)\) do (nothing|update set (.+))$/.exec(conflict);
          if (!target) throw error;
          const condition = target[1].split(/,\s*/).map((column) => column + " = " + values[columns.indexOf(column)]).join(" and ");
          const match = await run(this.connection, "select 1 from " + table + " where " + condition + " for update", bindings, false);
          if (!match.rowCount) throw error;
          if (!target[3]) return { rows: [], rowCount: 0 };
          const [assignments, predicate] = target[3].split(" where ");
          const constraint = predicate?.replace(/excluded\.(\w+)/g, (_, column: string) => values[columns.indexOf('"' + column + '"')]);
          result = await run(this.connection, "update " + table + " set " + assignments + " where " + condition + (constraint ? " and (" + constraint + ")" : ""), bindings, false);
          return returning ? selectInserted(condition) : result;
        }
        return returning ? selectInserted('"id" = ' + values[idIndex]) : result;
      }

      // The OAuth callback consumes a state with a guarded update. Lock its
      // primary key before updating so concurrent callbacks cannot both use it.
      const update = /^update "oauth_states" set .+ where (.+)$/.exec(write);
      if (update && returning) {
        const match = await run(this.connection, 'select "state" from "oauth_states" where ' + update[1] + " for update", params, false);
        if (!match.rowCount) return match;
        await run(this.connection, write, params, false);
        return run(this.connection, 'select ' + returning + ' from "oauth_states" where "state" = $1', [match.rows[0].state], arrayMode);
      }
      throw new Error("This write is unsupported by the local MySQL backend");
    });
  }
}

export class LocalMysqlPool {
  private readonly pool;

  constructor(connectionString: string) {
    const url = new URL(connectionString);
    this.pool = createPool({
      host: url.hostname,
      allowPublicKeyRetrieval: url.hostname === "127.0.0.1" || url.hostname === "localhost",
      port: Number(url.port || 3306),
      user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password),
      database: decodeURIComponent(url.pathname.slice(1)),
      timezone: "Z",
      typeCast(field, next) {
        if (field.type === "TINY" && field.length === 1) {
          const value = field.string();
          return value === null ? null : value === "1";
        }
        if (field.type === "DATE") return field.string();
        if (field.type === "NEWDECIMAL" && !field.table) {
          const value = field.string();
          return value === null ? null : Number(value);
        }
        return next();
      },
    });
  }

  async connect() {
    const connection = await this.pool.getConnection();
    try {
      await connection.query("set time_zone = '+00:00'");
      return new MysqlClient(connection);
    } catch (error) {
      connection.release();
      throw error;
    }
  }

  async query(query: PgQuery, params?: unknown[]) {
    const connection = await this.connect();
    try {
      return await connection.query(query, params);
    } finally {
      connection.release();
    }
  }
}
