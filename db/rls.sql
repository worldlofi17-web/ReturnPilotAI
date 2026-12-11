-- ReturnPilot AI – Row Level Security + data validation constraints.
-- Idempotent: safe to re-run. Apply after `drizzle-kit migrate`:
--   psql "$DATABASE_URL" -f db/rls.sql
--
-- Tenant model: every merchant-owned row has store_id; a store is owned by a
-- profile (auth.uid()). Policies below let an authenticated user see/modify only
-- rows whose store they own. Connection-credential tables (shopify_connections,
-- whatsapp_connections, sessions, auth_tokens, oauth_states, webhook_events) get
-- NO policies for client roles: they are reachable only by the server with the
-- service role / direct DB credentials, so tokens never reach the browser.

-- ---------------------------------------------------------------------------
-- 1. auth.uid() shim for plain PostgreSQL (Supabase already provides it).
-- ---------------------------------------------------------------------------
CREATE SCHEMA IF NOT EXISTS auth;

-- Supabase provides these roles; create them on plain PostgreSQL.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'auth' AND p.proname = 'uid'
  ) THEN
    EXECUTE $fn$
      CREATE FUNCTION auth.uid() RETURNS uuid
      LANGUAGE sql STABLE
      AS $body$
        SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid
      $body$
    $fn$;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Data validation constraints (idempotent).
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  -- Each block: drop if exists, then add.
  ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_status_chk;
  ALTER TABLE return_requests ADD CONSTRAINT return_requests_status_chk CHECK (
    status IN ('new','under_review','pending_approval','approved','rejected','pickup_pending','completed')
  );
  ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_eligibility_chk;
  ALTER TABLE return_requests ADD CONSTRAINT return_requests_eligibility_chk CHECK (
    eligibility IN ('eligible','ineligible','manual_review')
  );
  ALTER TABLE return_requests DROP CONSTRAINT IF EXISTS return_requests_rejection_reason_chk;
  ALTER TABLE return_requests ADD CONSTRAINT return_requests_rejection_reason_chk CHECK (
    status <> 'rejected' OR (rejection_reason IS NOT NULL AND length(trim(rejection_reason)) > 0)
  );

  ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_direction_chk;
  ALTER TABLE messages ADD CONSTRAINT messages_direction_chk CHECK (direction IN ('inbound','outbound'));
  ALTER TABLE messages DROP CONSTRAINT IF EXISTS messages_delivery_chk;
  ALTER TABLE messages ADD CONSTRAINT messages_delivery_chk CHECK (
    delivery_status IN ('received','queued','sent','delivered','read','failed')
  );

  ALTER TABLE return_evidence DROP CONSTRAINT IF EXISTS return_evidence_size_chk;
  ALTER TABLE return_evidence ADD CONSTRAINT return_evidence_size_chk CHECK (size_bytes > 0 AND size_bytes <= 10485760);

  ALTER TABLE return_policies DROP CONSTRAINT IF EXISTS return_policies_window_chk;
  ALTER TABLE return_policies ADD CONSTRAINT return_policies_window_chk CHECK (return_window_days BETWEEN 0 AND 365);

  ALTER TABLE return_items DROP CONSTRAINT IF EXISTS return_items_quantity_chk;
  ALTER TABLE return_items ADD CONSTRAINT return_items_quantity_chk CHECK (quantity > 0);

  ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_status_chk;
  ALTER TABLE conversations ADD CONSTRAINT conversations_status_chk CHECK (status IN ('open','escalated','closed'));

  ALTER TABLE shopify_connections DROP CONSTRAINT IF EXISTS shopify_connections_status_chk;
  ALTER TABLE shopify_connections ADD CONSTRAINT shopify_connections_status_chk CHECK (
    status IN ('connected','revoked','error','uninstalled')
  );
END $$;

-- ---------------------------------------------------------------------------
-- 3. Row Level Security.
-- ---------------------------------------------------------------------------
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_self ON profiles;
CREATE POLICY profiles_self ON profiles
  FOR ALL TO authenticated
  USING (id = auth.uid()) WITH CHECK (id = auth.uid());

DROP POLICY IF EXISTS stores_owner ON stores;
CREATE POLICY stores_owner ON stores
  FOR ALL TO authenticated
  USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid());

DO $$
DECLARE
  t text;
  tenant_tables text[] := ARRAY[
    'customers','products','orders','return_policies','conversations',
    'return_requests','return_items','return_evidence','messages',
    'notifications','return_analytics','activity_logs'
  ];
BEGIN
  FOREACH t IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_tenant', t);
    EXECUTE format($p$
      CREATE POLICY %I ON %I FOR ALL TO authenticated
      USING (store_id IN (SELECT id FROM stores WHERE owner_id = auth.uid()))
      WITH CHECK (store_id IN (SELECT id FROM stores WHERE owner_id = auth.uid()))
    $p$, t || '_tenant', t);
  END LOOP;
END $$;

-- Deny-by-default for credential / internal tables: RLS on, no client policies.
ALTER TABLE shopify_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE whatsapp_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE auth_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE oauth_states ENABLE ROW LEVEL SECURITY;
ALTER TABLE webhook_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON shopify_connections, whatsapp_connections, sessions, auth_tokens, oauth_states, webhook_events FROM anon, authenticated;
