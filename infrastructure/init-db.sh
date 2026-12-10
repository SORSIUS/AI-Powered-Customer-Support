#!/bin/sh
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<'SQL'
\getenv relay_password APP_DB_PASSWORD
CREATE ROLE relay LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD :'relay_password';
CREATE DATABASE relay OWNER relay;
SQL
