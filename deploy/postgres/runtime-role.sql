-- Provision non-owner API and worker roles.
-- Run after migrations, as the database owner. Never grant BYPASSRLS or
-- superuser. The API role cannot execute cross-tenant maintenance helpers; only
-- the worker role can. Migration 0006 revokes PUBLIC execute on the RLS helper
-- functions; this script restores only the grants required by each role.

\set ON_ERROR_STOP on

SET otp.runtime_user = :'runtime_user';
SET otp.worker_user = :'worker_user';

DO $$
BEGIN
  IF current_setting('otp.runtime_user') = current_setting('otp.worker_user') THEN
    RAISE EXCEPTION 'runtime and worker database roles must be different';
  END IF;

  IF current_setting('otp.runtime_user') IN (current_user, session_user) THEN
    RAISE EXCEPTION 'runtime role must not be the provisioning/owner role';
  END IF;

  IF current_setting('otp.worker_user') IN (current_user, session_user) THEN
    RAISE EXCEPTION 'worker role must not be the provisioning/owner role';
  END IF;
END;
$$;

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
  :'runtime_user',
  :'runtime_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'runtime_user')
\gexec

SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
  :'runtime_user',
  :'runtime_password'
)
\gexec

SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
  :'worker_user',
  :'worker_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'worker_user')
\gexec

SELECT format(
  'ALTER ROLE %I WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS',
  :'worker_user',
  :'worker_password'
)
\gexec

DO $$
DECLARE
  role_name text;
  role_oid oid;
  membership record;
BEGIN
  FOREACH role_name IN ARRAY ARRAY[
    current_setting('otp.runtime_user'),
    current_setting('otp.worker_user')
  ]
  LOOP
    SELECT oid INTO role_oid FROM pg_roles WHERE rolname = role_name;

    IF role_oid IS NULL THEN
      RAISE EXCEPTION 'role % was not created', role_name;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_roles
      WHERE oid = role_oid
        AND (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication OR NOT rolcanlogin OR rolinherit)
    ) THEN
      RAISE EXCEPTION 'role % has unsafe attributes', role_name;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_database
      WHERE datname = current_database() AND datdba = role_oid
    ) THEN
      RAISE EXCEPTION 'role % owns the application database', role_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_namespace
      WHERE nspowner = role_oid
        AND nspname NOT LIKE 'pg_%'
        AND nspname <> 'information_schema'
    ) THEN
      RAISE EXCEPTION 'role % owns an application schema', role_name;
    END IF;

    IF EXISTS (
      SELECT 1
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relowner = role_oid
        AND n.nspname NOT LIKE 'pg_%'
        AND n.nspname <> 'information_schema'
        AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')
    ) OR EXISTS (
      SELECT 1
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.proowner = role_oid
        AND n.nspname NOT LIKE 'pg_%'
        AND n.nspname <> 'information_schema'
    ) THEN
      RAISE EXCEPTION 'role % owns application objects', role_name;
    END IF;

    FOR membership IN
      SELECT m.roleid, m.member
      FROM pg_auth_members m
      WHERE m.member = role_oid
    LOOP
      EXECUTE format(
        'REVOKE %I FROM %I',
        pg_get_userbyid(membership.roleid),
        pg_get_userbyid(membership.member)
      );
    END LOOP;

    IF EXISTS (SELECT 1 FROM pg_auth_members WHERE member = role_oid) THEN
      RAISE EXCEPTION 'role % still has role memberships', role_name;
    END IF;
  END LOOP;
END;
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"runtime_user";
REVOKE ALL PRIVILEGES ON SCHEMA public FROM :"worker_user";
GRANT CONNECT ON DATABASE :"db" TO :"runtime_user";
GRANT CONNECT ON DATABASE :"db" TO :"worker_user";
GRANT USAGE ON SCHEMA public TO :"runtime_user";
GRANT USAGE ON SCHEMA public TO :"worker_user";

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"runtime_user";
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM :"worker_user";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"runtime_user";
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM :"worker_user";
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM :"runtime_user";
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM :"worker_user";

GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"runtime_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"worker_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"runtime_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"worker_user";
REVOKE ALL PRIVILEGES ON TABLE _migrations FROM :"runtime_user";
REVOKE ALL PRIVILEGES ON TABLE _migrations FROM :"worker_user";

GRANT EXECUTE ON FUNCTION public.app_current_tenant_id() TO :"runtime_user", :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_current_api_key_id() TO :"runtime_user", :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_due_webhook_tenants(timestamptz, integer) TO :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_requeue_stale_webhook_deliveries(
  timestamptz,
  timestamptz
) TO :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_delete_terminal_challenges(
  timestamptz,
  integer
) TO :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_delete_terminal_deliveries(
  timestamptz,
  integer
) TO :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_delete_webhook_deliveries(
  timestamptz,
  integer
) TO :"worker_user";
GRANT EXECUTE ON FUNCTION public.app_delete_telegram_link_tokens(
  timestamptz,
  integer
) TO :"worker_user";

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"worker_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"runtime_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"worker_user";
