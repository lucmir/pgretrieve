import { type Embedder, type PgRetrieveConfig, pgretrieve } from "../../src/index.js";
import { createTestDb } from "./db.js";

export const fakeEmbedder: Embedder = {
  model: "fake",
  dimensions: 3,
  embed: async (texts) => texts.map(() => [0, 0, 0]),
};

/** A test schema with a small `docs` table (ids 1–3) and a retriever pointed at it. */
export async function createDocsFixture() {
  const db = await createTestDb();
  await db.pool.query(`
    create table ${db.schema}.docs (
      id bigserial primary key,
      title text not null,
      content text not null,
      category text
    );
    insert into ${db.schema}.docs (title, content, category) values
      ('Terminating your subscription', 'Go to Settings, Billing and click End subscription.', 'billing'),
      ('Cancellation fees', 'If you cancel before the end of an annual plan, a fee applies.', 'billing'),
      ('Error E1043 when paying', 'E1043 means your card was declined.', 'payments');
  `);

  function retriever(overrides: Partial<PgRetrieveConfig> = {}) {
    return pgretrieve({
      db: db.pool,
      table: `${db.schema}.docs`,
      textColumns: ["title", "content"],
      embedder: fakeEmbedder,
      ...overrides,
    });
  }

  return { ...db, sidecar: `pgretrieve."${db.schema}__docs"`, retriever };
}
