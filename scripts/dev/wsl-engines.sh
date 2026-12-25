#!/usr/bin/env bash
# Idempotent provisioning script for local Tier 2 evidence engines inside WSL2 Ubuntu.
# Credentials here are throwaway local test defaults only — never use in production.
set -euo pipefail

if ! command -v lsb_release >/dev/null 2>&1; then
  sudo apt-get update -y
  sudo apt-get install -y lsb-release curl gnupg ca-certificates
fi

CODENAME="$(lsb_release -cs)"
echo "Detected Ubuntu codename: ${CODENAME}"

sudo apt-get update -y

# Install PostgreSQL 16 (via PGDG if distro default is not 16)
if ! dpkg -s postgresql-16 >/dev/null 2>&1; then
  if apt-cache show postgresql-16 >/dev/null 2>&1; then
    sudo apt-get install -y postgresql-16 postgresql-client-16
  else
    echo "Adding PGDG apt repository for PostgreSQL 16..."
    sudo install -d /usr/share/postgresql-common/pgdg
    sudo curl -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc --fail https://www.postgresql.org/media/keys/ACCC4CF8.asc
    echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${CODENAME}-pgdg main" | sudo tee /etc/apt/sources.list.d/pgdg.list >/dev/null
    sudo apt-get update -y
    sudo apt-get install -y postgresql-16 postgresql-client-16
  fi
fi

# Install MySQL Server
if ! dpkg -s mysql-server >/dev/null 2>&1; then
  sudo apt-get install -y mysql-server
fi

# Configure PostgreSQL 16
sudo service postgresql start
PG_CONF="/etc/postgresql/16/main/postgresql.conf"
PG_HBA="/etc/postgresql/16/main/pg_hba.conf"
if [ -f "${PG_CONF}" ]; then
  sudo sed -i "s/^#\?listen_addresses\s*=.*/listen_addresses = 'localhost'/" "${PG_CONF}"
fi
if [ -f "${PG_HBA}" ] && ! sudo grep -q "handrail_test" "${PG_HBA}"; then
  echo "host all handrail_test 127.0.0.1/32 scram-sha-256" | sudo tee -a "${PG_HBA}" >/dev/null
  echo "host all handrail_test ::1/128 scram-sha-256" | sudo tee -a "${PG_HBA}" >/dev/null
fi
sudo service postgresql restart

sudo -u postgres psql -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'handrail_test') THEN
    CREATE ROLE handrail_test LOGIN PASSWORD 'handrail_test_only';
  END IF;
END $$;
SELECT 'CREATE DATABASE handrail_test OWNER handrail_test'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'handrail_test')\gexec
SELECT 'CREATE DATABASE handrail_target_test OWNER handrail_test'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'handrail_target_test')\gexec
SQL

# Configure MySQL
sudo service mysql start
sudo mysql <<'SQL'
CREATE DATABASE IF NOT EXISTS handrail_target_test;
CREATE DATABASE IF NOT EXISTS handrail_test;
CREATE USER IF NOT EXISTS 'handrail_test'@'127.0.0.1' IDENTIFIED BY 'handrail_test_only';
CREATE USER IF NOT EXISTS 'handrail_test'@'localhost' IDENTIFIED BY 'handrail_test_only';
GRANT ALL PRIVILEGES ON handrail_target_test.* TO 'handrail_test'@'127.0.0.1';
GRANT ALL PRIVILEGES ON handrail_target_test.* TO 'handrail_test'@'localhost';
GRANT ALL PRIVILEGES ON handrail_test.* TO 'handrail_test'@'127.0.0.1';
GRANT ALL PRIVILEGES ON handrail_test.* TO 'handrail_test'@'localhost';
FLUSH PRIVILEGES;
SQL

echo "=== Local Tier 2 test connection strings (throwaway credentials) ==="
echo "DATABASE_URL=postgres://handrail_test:handrail_test_only@127.0.0.1:5432/handrail_test"
echo "TARGET_DATABASE_URL=postgres://handrail_test:handrail_test_only@127.0.0.1:5432/handrail_target_test"
echo "MYSQL_TARGET_URL=mysql://handrail_test:handrail_test_only@127.0.0.1:3306/handrail_target_test"
