// Respaldo lógico de BASE + ARCHIVOS y comprobación de restauración en un destino AISLADO.
//   npm run ops:backup -- backup <directorio>          (lee MIGRATE_DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
//   npm run ops:backup -- restore-check <directorio>   (restaura en un clúster PostgreSQL temporal y en una carpeta temporal;
//                                                       nunca toca la base ni el bucket activos)
// Por qué un script propio: el plan gratuito de Supabase no incluye respaldos automáticos y aquí no hay pg_dump ni Docker.
// El respaldo es una instantánea consistente (REPEATABLE READ de solo lectura) de cada tabla de `public` en JSON por línea, con
// recuento y huella por tabla, más cada objeto del bucket con su SHA-256. NO sustituye los respaldos gestionados del proveedor
// de producción (ver docs/LANZAMIENTO_VISTOBUENO.md). Contiene datos del entorno: úsese solo en un directorio privado.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";
import { pgConfig } from "../src/server/db-ssl";
import { migrate } from "./migrate";

const need = (k: string) => { const v = process.env[k]; if (!v) { console.error(`Falta ${k}`); process.exit(2); } return v; };
const q = (name: string) => `"${name.replace(/"/g, '""')}"`;
const SKIP_LOAD = new Set(["app_environment", "schema_migrations"]); // se recrean con las migraciones (la declaración de entorno es inmutable)
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const digestSql = (t: string) => `select count(*)::int n, coalesce(md5(string_agg(to_jsonb(t)::text, '|' order by to_jsonb(t)::text collate "C")), '') d from ${q(t)} t`;

type Manifest = { version: 1; createdAt: string; environment: string; migrations: string[]; tables: Record<string, { rows: number; digest: string; file: string; sha256: string }>; bucket: string; objects: Array<{ key: string; bytes: number; sha256: string }> };

async function listKeys(sb: string, key: string, bucket: string, prefix = ""): Promise<string[]> {
  const r = await fetch(`${sb}/storage/v1/object/list/${bucket}`, { method: "POST", headers: { Authorization: `Bearer ${key}`, apikey: key, "Content-Type": "application/json" }, body: JSON.stringify({ prefix, limit: 1000 }) });
  if (!r.ok) throw new Error(`listado del bucket: HTTP ${r.status}`);
  const out: string[] = [];
  for (const e of (await r.json()) as Array<{ name: string; id: string | null }>) {
    const full = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.id) out.push(full); else out.push(...(await listKeys(sb, key, bucket, full)));
  }
  return out;
}

async function backup(dir: string) {
  const url = need("MIGRATE_DATABASE_URL"), sb = need("SUPABASE_URL"), key = need("SUPABASE_SERVICE_ROLE_KEY"), bucket = process.env.SUPABASE_STORAGE_BUCKET ?? "vistobueno-private";
  fs.mkdirSync(path.join(dir, "tables"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dir, "objects"), { recursive: true, mode: 0o700 });
  const c = new pg.Client(pgConfig(url));
  await c.connect();
  const m: Manifest = { version: 1, createdAt: new Date().toISOString(), environment: "", migrations: [], tables: {}, bucket, objects: [] };
  try {
    await c.query("begin isolation level repeatable read read only");
    await c.query("set local time zone 'UTC'"); // la huella compara texto JSON: sin zona horaria de sesión
    m.environment = (await c.query("select kind from app_environment")).rows[0]?.kind ?? "sin-declarar";
    m.migrations = (await c.query("select name from schema_migrations order by name")).rows.map((r) => r.name);
    const tables = (await c.query("select tablename from pg_tables where schemaname = 'public' order by 1")).rows.map((r) => r.tablename as string);
    for (const t of tables) {
      const file = path.join("tables", `${t}.ndjson`);
      const lines: string[] = [];
      await c.query(`declare cur no scroll cursor for select to_jsonb(t) j from ${q(t)} t`);
      for (;;) {
        const r = await c.query("fetch 500 from cur");
        if (!r.rowCount) break;
        for (const row of r.rows) lines.push(JSON.stringify(row.j));
      }
      await c.query("close cur");
      const body = lines.length ? lines.join("\n") + "\n" : "";
      fs.writeFileSync(path.join(dir, file), body, { mode: 0o600 });
      const d = (await c.query(digestSql(t))).rows[0];
      m.tables[t] = { rows: d.n, digest: d.d, file, sha256: sha(body) };
    }
    await c.query("commit");
  } finally { await c.end(); }
  for (const k of await listKeys(sb, key, bucket)) {
    const r = await fetch(`${sb}/storage/v1/object/${bucket}/${k}`, { headers: { Authorization: `Bearer ${key}`, apikey: key } });
    if (!r.ok) throw new Error(`objeto no descargable (HTTP ${r.status})`);
    const buf = Buffer.from(await r.arrayBuffer());
    const dest = path.join(dir, "objects", k);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    fs.writeFileSync(dest, buf, { mode: 0o600 });
    m.objects.push({ key: k, bytes: buf.length, sha256: sha(buf) });
  }
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(m, null, 2), { mode: 0o600 });
  const rows = Object.values(m.tables).reduce((s, t) => s + t.rows, 0);
  console.log(`Respaldo: entorno ${m.environment}; ${Object.keys(m.tables).length} tablas, ${rows} filas; ${m.objects.length} objeto(s) (${m.objects.reduce((s, o) => s + o.bytes, 0)} bytes) → ${dir}`);
}

async function restoreCheck(dir: string) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8")) as Manifest;
  const problems: string[] = [];
  // 1) integridad de los archivos del respaldo
  for (const [t, info] of Object.entries(m.tables)) if (sha(fs.readFileSync(path.join(dir, info.file))) !== info.sha256) problems.push(`tabla ${t}: el archivo del respaldo no coincide con su huella`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-restore-"));
  const port = 55911;
  const ep = new EmbeddedPostgres({ databaseDir: path.join(tmp, "pg"), user: "postgres", password: "postgres", port, persistent: false, onLog: () => {}, onError: () => {} });
  await ep.initialise(); await ep.start(); await ep.createDatabase("restauracion");
  const url = `postgres://postgres:postgres@localhost:${port}/restauracion`;
  try {
    await migrate(url, { dev: m.environment === "development" });
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    try {
      await c.query("set time zone 'UTC'");
      await c.query("set session_replication_role = replica"); // carga sin disparar triggers de límites/inmutabilidad ni exigir orden de FK
      for (const [t, info] of Object.entries(m.tables)) {
        if (SKIP_LOAD.has(t)) continue;
        const rows = fs.readFileSync(path.join(dir, info.file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
        await c.query(`delete from ${q(t)}`); // las tablas sembradas por las migraciones (p. ej. plan_limits) se sustituyen por el respaldo
        if (rows.length) await c.query(`insert into ${q(t)} overriding system value select * from jsonb_populate_recordset(null::${q(t)}, $1::jsonb)`, [JSON.stringify(rows)]);
      }
      // las columnas de identidad GENERATED ALWAYS se cargaron con sus valores originales: se reajusta su secuencia
      for (const r of (await c.query("select table_name t, column_name col from information_schema.columns where table_schema = 'public' and is_identity = 'YES'")).rows) {
        await c.query(`select setval(pg_get_serial_sequence($1, $2), greatest((select coalesce(max(${q(r.col)}), 0) from ${q(r.t)}), 1))`, [`public.${q(r.t)}`, r.col]);
      }
      await c.query("set session_replication_role = origin");
      // 2) conteos y huella por tabla
      for (const [t, info] of Object.entries(m.tables)) {
        if (SKIP_LOAD.has(t)) continue;
        const d = (await c.query(digestSql(t))).rows[0];
        if (d.n !== info.rows || d.d !== info.digest) problems.push(`tabla ${t}: filas ${d.n}/${info.rows}, huella ${d.d === info.digest ? "igual" : "distinta"}`);
      }
      // 3) integridad referencial real (claves foráneas simples y compuestas) tras la carga
      const fks = (await c.query(`select c.conname, c.conrelid::regclass::text child, c.confrelid::regclass::text parent,
          (select array_agg(a.attname::text order by k.ord) from unnest(c.conkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum) ccols,
          (select array_agg(a.attname::text order by k.ord) from unnest(c.confkey) with ordinality k(attnum, ord) join pg_attribute a on a.attrelid = c.confrelid and a.attnum = k.attnum) pcols
        from pg_constraint c where c.contype = 'f' and c.connamespace = 'public'::regnamespace`)).rows;
      let orphans = 0;
      for (const f of fks) {
        const on = (f.ccols as string[]).map((col, i) => `p.${q(f.pcols[i])} = ch.${q(col)}`).join(" and ");
        const notNull = (f.ccols as string[]).map((col) => `ch.${q(col)} is not null`).join(" and ");
        const n = (await c.query(`select count(*)::int n from ${f.child} ch where ${notNull} and not exists (select 1 from ${f.parent} p where ${on})`)).rows[0].n;
        if (n) { orphans += n; problems.push(`clave foránea ${f.conname}: ${n} fila(s) huérfana(s)`); }
      }
      // 4) controles de seguridad conservados en la restauración
      const noRls = (await c.query("select count(*)::int n from pg_tables where schemaname = 'public' and not rowsecurity")).rows[0].n;
      if (noRls) problems.push(`${noRls} tabla(s) sin RLS tras restaurar`);
      const anon = (await c.query("select has_table_privilege('anon', 'public.projects', 'select') a")).rows[0]?.a;
      if (anon === true) problems.push("anon puede leer proyectos tras restaurar");
      console.log(`Base restaurada en un clúster temporal (${Object.keys(m.tables).length} tablas; ${fks.length} claves foráneas comprobadas, ${orphans} huérfanas).`);
    } finally { await c.end(); }
  } finally { await ep.stop().catch(() => {}); fs.rmSync(tmp, { recursive: true, force: true }); }
  // 5) archivos: copia a una carpeta temporal aislada y verificación de SHA-256
  const objTmp = fs.mkdtempSync(path.join(os.tmpdir(), "vb-restore-obj-"));
  try {
    for (const o of m.objects) {
      const dest = path.join(objTmp, o.key);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(path.join(dir, "objects", o.key), dest);
      const buf = fs.readFileSync(dest);
      if (buf.length !== o.bytes || sha(buf) !== o.sha256) problems.push(`objeto ${o.key}: tamaño o SHA-256 distinto`);
    }
    console.log(`Archivos restaurados en carpeta temporal: ${m.objects.length} objeto(s) verificados por SHA-256.`);
  } finally { fs.rmSync(objTmp, { recursive: true, force: true }); }
  if (problems.length) { console.error("RESTAURACIÓN CON DIFERENCIAS:\n - " + problems.join("\n - ")); process.exit(1); }
  console.log("Restauración comprobada: conteos, huellas, claves foráneas, RLS y archivos coinciden con el respaldo.");
}

const [cmd, dir] = process.argv.slice(2);
if (!dir || (cmd !== "backup" && cmd !== "restore-check")) { console.error("Uso: ops-backup.ts <backup|restore-check> <directorio>"); process.exit(2); }
await (cmd === "backup" ? backup(dir) : restoreCheck(dir));
