\set ON_ERROR_STOP on
BEGIN;
LOCK TABLE store_domains,short_links,storefront_versions IN SHARE ROW EXCLUSIVE MODE;
CREATE TEMP TABLE moved_hosts(old_host text PRIMARY KEY,new_host text UNIQUE) ON COMMIT DROP;
INSERT INTO moved_hosts
SELECT hostname, regexp_replace(hostname, '\.' || replace(:'old_base', '.', '\.') || '$', '.' || :'new_base')
FROM store_domains WHERE kind='SUBDOMAIN'
AND hostname ~ ('^[a-z0-9-]+\.' || replace(:'old_base', '.', '\.') || '$');
-- Abort on a target already owned by any row; never merge shops.
DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM moved_hosts m JOIN store_domains d ON d.hostname=m.new_host)
 THEN RAISE EXCEPTION 'Target hostname collision'; END IF;
END $$;
TABLE moved_hosts;
CREATE FUNCTION pg_temp.move_url(s text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE m record; BEGIN
 FOR m IN SELECT * FROM moved_hosts LOOP
 s:=regexp_replace(s, '(https?://)' || replace(m.old_host,'.','\.') || '(?=[:/?#]|$)', '\1' || m.new_host,'g');
 END LOOP; RETURN s;
END $$;
CREATE FUNCTION pg_temp.move_json(j jsonb) RETURNS jsonb LANGUAGE plpgsql AS $$
BEGIN
 CASE jsonb_typeof(j)
 WHEN 'string' THEN RETURN to_jsonb(pg_temp.move_url(j #>> '{}'));
 WHEN 'array' THEN RETURN COALESCE((SELECT jsonb_agg(pg_temp.move_json(v) ORDER BY ord) FROM jsonb_array_elements(j) WITH ORDINALITY e(v,ord)), '[]'::jsonb);
 WHEN 'object' THEN RETURN COALESCE((SELECT jsonb_object_agg(k,pg_temp.move_json(v)) FROM jsonb_each(j) e(k,v)), '{}'::jsonb);
 ELSE RETURN j;
 END CASE;
END $$;
UPDATE short_links SET target_url=pg_temp.move_url(target_url)
WHERE target_url IS DISTINCT FROM pg_temp.move_url(target_url);
-- Preserve tokens/paths, JSON structure and unrelated custom-domain links. Covers archived versions too.
UPDATE storefront_versions SET data=pg_temp.move_json(data)
WHERE data IS DISTINCT FROM pg_temp.move_json(data);
UPDATE store_domains d SET hostname=m.new_host FROM moved_hosts m WHERE d.hostname=m.old_host;
SELECT count(*) AS old_free_addresses_remaining FROM store_domains
WHERE kind='SUBDOMAIN' AND hostname ~ ('^[a-z0-9-]+\.' || replace(:'old_base', '.', '\.') || '$');
SELECT count(*) AS old_link_targets_remaining FROM short_links
WHERE target_url IS DISTINCT FROM pg_temp.move_url(target_url);
SELECT count(*) AS old_version_links_remaining FROM storefront_versions
WHERE data IS DISTINCT FROM pg_temp.move_json(data);
-- The invoking session chooses COMMIT or ROLLBACK. Default rehearsal never persists data.
\if :apply
COMMIT;
\else
ROLLBACK;
\endif
