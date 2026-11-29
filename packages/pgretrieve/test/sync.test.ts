import type pg from "pg";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createDocsFixture } from "./helpers/docs.js";

let db: Awaited<ReturnType<typeof createDocsFixture>>;
let pool: pg.Pool;
let sidecar: string;
let retriever: typeof db.retriever;

beforeEach(async () => {
  db = await createDocsFixture();
  ({ pool, sidecar, retriever } = db);
});

afterEach(async () => {
  await db.cleanup();
});

describe("sync() keyword data", () => {
  test("indexes existing rows", async () => {
    const r = retriever();
    await r.setup();

    const result = await r.sync();

    expect(result.indexed).toBe(3);
    const { rows } = await pool.query(`select tsv::text as tsv from ${sidecar} order by source_id`);
    expect(rows).toHaveLength(3);
    expect(rows[0].tsv).toContain("'termin'"); // "Terminating" is stemmed
  });

  test("indexes rows inserted after the last sync", async () => {
    const r = retriever();
    await r.setup();
    await r.sync();

    await pool.query(
      `insert into ${db.schema}.docs (title, content) values ('Refund policy', 'Refunds take 5 days.')`,
    );
    await r.sync();

    const { rows } = await pool.query(`select tsv::text as tsv from ${sidecar} where source_id = 4`);
    expect(rows[0].tsv).toContain("'refund'");
  });

  test("refreshes keyword data and hash when text changes", async () => {
    const r = retriever();
    await r.setup();
    await r.sync();
    const before = await pool.query(`select text_hash from ${sidecar} where source_id = 1`);

    await pool.query(`update ${db.schema}.docs set content = 'Use the cancel button.' where id = 1`);
    await r.sync();

    const after = await pool.query(`select text_hash, tsv::text as tsv from ${sidecar} where source_id = 1`);
    expect(after.rows[0].text_hash).not.toBe(before.rows[0].text_hash);
    expect(after.rows[0].tsv).toContain("'button'");
  });

  test("only reprocesses rows whose text changed", async () => {
    const r = retriever();
    await r.setup();
    await r.sync();

    await pool.query(`update ${db.schema}.docs set category = 'other' where id = 1`); // not a text column
    await pool.query(`update ${db.schema}.docs set title = 'New title' where id = 2`);

    expect(await r.sync()).toEqual({ indexed: 1, removed: 0 });
  });

  test("treats text moving between columns as a change", async () => {
    await pool.query(`create table ${db.schema}.notes (id int primary key, a text, b text)`);
    await pool.query(`insert into ${db.schema}.notes values (1, 'hello', null)`);
    const r = retriever({ table: `${db.schema}.notes`, textColumns: ["a", "b"] });
    await r.setup();
    await r.sync();

    await pool.query(`update ${db.schema}.notes set a = null, b = 'hello' where id = 1`);

    expect(await r.sync()).toEqual({ indexed: 1, removed: 0 });
  });

  test("indexes rows whose text columns are null", async () => {
    await pool.query(`create table ${db.schema}.notes (id int primary key, a text, b text)`);
    await pool.query(`insert into ${db.schema}.notes values (1, null, 'only b'), (2, null, null)`);
    const r = retriever({ table: `${db.schema}.notes`, textColumns: ["a", "b"] });
    await r.setup();

    expect(await r.sync()).toEqual({ indexed: 2, removed: 0 });
  });

  test("removes search data for deleted rows", async () => {
    const r = retriever();
    await r.setup();
    await r.sync();

    await pool.query(`delete from ${db.schema}.docs where id = 1`);
    const result = await r.sync();

    expect(result.removed).toBe(1);
    const { rows } = await pool.query(`select 1 from ${sidecar} where source_id = 1`);
    expect(rows).toHaveLength(0);
  });

  test("handles table and column names that need quoting", async () => {
    await pool.query(`create table ${db.schema}."Help Docs" ("Doc Id" int primary key, "Body Text" text)`);
    await pool.query(`insert into ${db.schema}."Help Docs" values (1, 'Quoted names work')`);
    const r = retriever({ table: `${db.schema}.Help Docs`, textColumns: ["Body Text"] });

    await r.setup();
    await r.sync();

    const { rows } = await pool.query(`select tsv::text as tsv from pgretrieve."${db.schema}__Help Docs"`);
    expect(rows[0].tsv).toContain("'quot'");
  });
});
