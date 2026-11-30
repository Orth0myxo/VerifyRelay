#!/usr/bin/env bash
set -euo pipefail

required_vars=(
  OWNER_DATABASE_URL
  POSTGRES_RUNTIME_USER
  POSTGRES_RUNTIME_PASSWORD
  POSTGRES_WORKER_USER
  POSTGRES_WORKER_PASSWORD
)

for name in "${required_vars[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    printf 'Missing required environment variable: %s\n' "$name" >&2
    exit 1
  fi
done

DB_NAME="${PGDATABASE:-${POSTGRES_DB:-}}"
if [[ -z "$DB_NAME" ]]; then
  printf 'Set PGDATABASE or POSTGRES_DB to the application database name.\n' >&2
  exit 1
fi

if [[ "${CONFIRM_RELEASE:-}" != "yes" ]]; then
  printf 'Refusing to modify the database. Re-run with CONFIRM_RELEASE=yes.\n' >&2
  exit 1
fi

if ! command -v psql >/dev/null 2>&1; then
  printf 'psql is required to apply deploy/postgres/runtime-role.sql.\n' >&2
  exit 1
fi

if [[ ! -f dist/infrastructure/database/migrate-cli.js ]]; then
  printf 'Build output is missing. Run npm run build before this release.\n' >&2
  exit 1
fi

if [[ ! -f deploy/postgres/runtime-role.sql ]]; then
  printf 'deploy/postgres/runtime-role.sql is missing. Run from the repository root.\n' >&2
  exit 1
fi

printf 'Applying database migrations as the owner...\n'
DATABASE_URL="$OWNER_DATABASE_URL" node dist/infrastructure/database/migrate-cli.js

printf 'Provisioning non-owner runtime and worker roles...\n'
psql "$OWNER_DATABASE_URL" \
  -v ON_ERROR_STOP=1 \
  -v runtime_user="$POSTGRES_RUNTIME_USER" \
  -v runtime_password="$POSTGRES_RUNTIME_PASSWORD" \
  -v worker_user="$POSTGRES_WORKER_USER" \
  -v worker_password="$POSTGRES_WORKER_PASSWORD" \
  -v db="$DB_NAME" \
  -f deploy/postgres/runtime-role.sql

printf 'Release migrations and runtime-role provisioning complete.\n'
