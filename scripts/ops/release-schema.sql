-- The caller uses a repeatable-read snapshot with search_path=pg_catalog.
-- Compare definitions by name. Physical IDs, statistics, grants and ownership
-- vary by installation and are handled separately from the schema gate.
WITH relations AS (
  SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
), definitions AS (
  SELECT 'relation' AS kind, relname AS name,
    jsonb_build_array(relkind, relpersistence, relrowsecurity, relforcerowsecurity,
      relreplident, reloptions,
      CASE WHEN relkind IN ('v','m') THEN pg_get_viewdef(oid) END) AS definition
    FROM relations
  UNION ALL
  SELECT 'column', format('%I.%I', r.relname, a.attname),
    jsonb_build_array(format_type(a.atttypid, a.atttypmod), a.attnotnull,
      a.attidentity, a.attgenerated, c.collname, pg_get_expr(d.adbin, d.adrelid))
    FROM relations r JOIN pg_attribute a ON a.attrelid = r.oid
    LEFT JOIN pg_attrdef d ON d.adrelid = r.oid AND d.adnum = a.attnum
    LEFT JOIN pg_collation c ON c.oid = a.attcollation
    WHERE a.attnum > 0 AND NOT a.attisdropped AND r.relkind NOT IN ('i','I','S')
  UNION ALL
  SELECT 'constraint', format('%I.%I', r.relname, c.conname),
    jsonb_build_array(pg_get_constraintdef(c.oid), c.convalidated)
    FROM relations r JOIN pg_constraint c ON c.conrelid = r.oid
  UNION ALL
  SELECT 'index', r.relname, jsonb_build_array(pg_get_indexdef(r.oid),
    i.indisvalid, i.indisready, i.indisclustered, i.indisreplident)
    FROM relations r JOIN pg_index i ON i.indexrelid = r.oid
  UNION ALL
  SELECT 'trigger', format('%I.%I', r.relname, t.tgname),
    jsonb_build_array(pg_get_triggerdef(t.oid), t.tgenabled)
    FROM relations r JOIN pg_trigger t ON t.tgrelid = r.oid WHERE NOT t.tgisinternal
  UNION ALL
  SELECT 'routine', format('%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid)),
    to_jsonb(pg_get_functiondef(p.oid))
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.prokind IN ('f','p','w')
  UNION ALL
  SELECT 'enum', t.typname, jsonb_agg(e.enumlabel ORDER BY e.enumsortorder)
    FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    JOIN pg_enum e ON e.enumtypid = t.oid WHERE n.nspname = 'public' GROUP BY t.typname
  UNION ALL
  SELECT 'sequence', r.relname, jsonb_build_array(format_type(s.seqtypid, NULL),
    s.seqstart, s.seqincrement, s.seqmax, s.seqmin, s.seqcache, s.seqcycle)
    FROM relations r JOIN pg_sequence s ON s.seqrelid = r.oid
  UNION ALL
  SELECT 'policy', format('%I.%I', r.relname, p.polname),
    jsonb_build_array(p.polcmd, p.polpermissive,
      ARRAY(SELECT CASE WHEN role = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(role) END
        FROM unnest(p.polroles) role ORDER BY 1),
      pg_get_expr(p.polqual, p.polrelid), pg_get_expr(p.polwithcheck, p.polrelid))
    FROM relations r JOIN pg_policy p ON p.polrelid = r.oid
)
-- Different constraint types can share a name after PostgreSQL truncates it.
SELECT kind, name, definition FROM definitions
ORDER BY kind COLLATE "C", name COLLATE "C", definition::text COLLATE "C"
