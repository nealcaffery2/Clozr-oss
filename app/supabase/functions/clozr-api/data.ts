import postgres from "npm:postgres@3.4.7";

export type Transaction = postgres.TransactionSql;
type Fields = Record<string, unknown>;
export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function object(value: unknown): Fields {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError("Expected a JSON object.");
  }
  return value as Fields;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^[a-z_][a-z0-9_]{0,62}$/.test(value)) {
    throw new RequestError("Invalid table or column name.");
  }
  return value;
}

function fields(value: unknown): Fields {
  if (value === undefined) return {};
  const record = object(value);
  Object.keys(record).forEach(identifier);
  return record;
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  const result = value ?? fallback;
  if (typeof result !== "number" || !Number.isInteger(result) || result < min || result > max) {
    throw new RequestError("Invalid page size or offset.");
  }
  return result;
}

/** Base tables must enforce RLS. Security-invoker views use the same rules of their underlying relations. */
async function relations(tx: Transaction, table?: string) {
  return await tx`
    select c.relname as name, c.relkind = 'v' as view,
      to_json(array(select a.attname from pg_catalog.pg_index i
        join pg_catalog.pg_attribute a on a.attrelid = c.oid and a.attnum = any(i.indkey)
        where i.indrelid = c.oid and i.indisprimary and a.attnum > 0 order by a.attnum)) as primary_key
    from pg_catalog.pg_class c
    join pg_catalog.pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and (c.relkind in ('r', 'p') and c.relrowsecurity
        or c.relkind = 'v' and c.reloptions @> array['security_invoker=true'])
      and has_any_column_privilege(c.oid, 'SELECT')
      and (${table ?? null}::text is null or c.relname = ${table ?? null})
    order by c.relname
  `;
}

export async function run(tx: Transaction, operation: unknown, input: Fields) {
  if (operation === "tables") return await relations(tx);

  if (operation === "file") {
    const { bucket, path } = input;
    if (
      typeof bucket !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(bucket) ||
      typeof path !== "string" || path.length > 1024 || /[%?#\\\x00-\x1f\x7f]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    ) {
      throw new RequestError("Provide a storage bucket and a canonical file path.");
    }
    const [file] = await tx`select 1 from storage.objects where bucket_id = ${bucket} and name = ${path}`;
    if (!file) throw new RequestError("File is unavailable to this account.", 404);
    return { bucket, path };
  }

  const table = identifier(input.table);
  const [relation] = await relations(tx, table);
  if (!relation) throw new RequestError("Table is unavailable to this account.", 404);

  if (operation === "columns") {
    return await tx`select column_name, data_type, is_nullable, is_generated
      from information_schema.columns where table_schema = 'public' and table_name = ${table}
      order by ordinal_position`;
  }

  const target = tx`public.${tx(table)}`;
  const eq = fields(input.eq);
  const contains = fields(input.contains);
  const select = input.columns ?? [];
  if (!Array.isArray(select) || select.length > 80) throw new RequestError("Invalid column list.");
  const projection = select.length ? tx(select.map(identifier)) : tx`*`;
  const json = (value: Fields) => tx.json(value as postgres.JSONValue);
  const typed = (value: Fields) => tx`jsonb_populate_record(null::${target}, ${json(value)}::jsonb)`;
  const predicates = Object.keys(eq).map((column) =>
    tx`t.${tx(column)} is not distinct from (${typed(eq)}).${tx(column)}`
  );
  for (const [column, value] of Object.entries(contains)) {
    if (typeof value !== "string" || value.length > 500) {
      throw new RequestError("Contains filters require text up to 500 characters.");
    }
    predicates.push(tx`strpos(lower(t.${tx(column)}::text), lower(${value})) > 0`);
  }
  const where = predicates.reduce((all, clause) => tx`${all} and ${clause}`, tx`true`);

  if (operation === "read") {
    const limit = integer(input.limit, 25, 1, 100);
    const offset = integer(input.offset, 0, 0, 1_000_000);
    const order: string[] = [
      ...new Set<string>([
        ...(input.order === undefined ? [] : [identifier(input.order)]),
        ...relation.primary_key,
      ]),
    ];
    const orderBy = order.map((column) => tx`t.${tx(column)} ${input.desc === true ? tx`desc` : tx`asc`}`);
    const ordered = orderBy.length
      ? tx`order by ${orderBy.slice(1).reduce((all, column) => tx`${all}, ${column}`, orderBy[0])}`
      : tx``;
    return await tx`select ${projection} from ${target} t where ${where} ${ordered} limit ${limit} offset ${offset}`;
  }

  if (relation.view) throw new RequestError("Views support reads only.");
  if (operation === "update" || operation === "delete") {
    const key: string[] = relation.primary_key;
    if (!key.length || !key.every((column) => Object.hasOwn(eq, column) && eq[column] != null)) {
      throw new RequestError("Update and delete require an exact match on every primary key column.");
    }
  }

  if (operation === "delete") {
    const result = await tx`delete from ${target} t where ${where}`;
    return { affected: result.count };
  }
  if (operation !== "insert" && operation !== "update") throw new RequestError("Unknown operation.");
  const data = fields(input.data);
  const columns = Object.keys(data);
  if (!columns.length) throw new RequestError("Provide at least one field in data.");
  const values = columns.map((column) => tx`(${typed(data)}).${tx(column)}`);
  const valueList = values.slice(1).reduce((all, value) => tx`${all}, ${value}`, values[0]);
  if (operation === "insert") {
    return await tx`insert into ${target} (${tx(columns)}) values (${valueList}) returning ${projection}`;
  }
  return await tx`update ${target} t set (${
    tx(columns)
  }) = row(${valueList}) where ${where} returning ${projection}`;
}
