import { ident } from "./sql.js";
import { resolveTable } from "./table.js";
import type { PgRetrieveConfig } from "./types.js";

export interface SyncResult {
  /** Rows whose keyword data was created or refreshed. */
  indexed: number;
  /** Search rows removed because their source row was deleted. */
  removed: number;
}

/**
 * Brings the sidecar up to date with the user's table:
 * re-indexes rows whose text changed (by hash) and removes rows that no longer exist.
 */
export async function sync(config: PgRetrieveConfig): Promise<SyncResult> {
  const t = await resolveTable(config.db, config);
  const pk = ident(t.pk.column);
  const cols = config.textColumns.map((c) => `s.${ident(c)}`).join(", ");

  // The hash covers each column separately (a JSON array), so moving text from one column
  // to another, or null vs empty string, counts as a change.
  // Only new or changed rows are written: unchanged rows cost a hash, not a tsvector + write.
  const upserted = await config.db.query(
    `with changed as (
       insert into ${t.sidecar} (source_id, tsv, text_hash)
       select s.${pk}, to_tsvector($1::regconfig, concat_ws(' ', ${cols})), h.text_hash
       from ${t.source} s
       cross join lateral (select md5(jsonb_build_array(${cols})::text) as text_hash) h
       left join ${t.sidecar} p on p.source_id = s.${pk}
       where p.source_id is null or p.text_hash <> h.text_hash
       on conflict (source_id) do update set tsv = excluded.tsv, text_hash = excluded.text_hash
       returning 1
     )
     select count(*)::int as n from changed`,
    [config.language ?? "english"],
  );

  // No foreign key, so deleted source rows leave orphans behind until this runs.
  const removed = await config.db.query(
    `with gone as (
       delete from ${t.sidecar} p
       where not exists (select 1 from ${t.source} s where s.${pk} = p.source_id)
       returning 1
     )
     select count(*)::int as n from gone`,
  );

  return { indexed: upserted.rows[0].n, removed: removed.rows[0].n };
}
