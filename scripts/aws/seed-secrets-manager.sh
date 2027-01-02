#!/usr/bin/env bash
# =============================================================================
# Handrail Phase B — Zero-Plaintext AWS Secrets Manager Seeder
# =============================================================================
# Generates fresh cryptographic material locally and stores it directly into
# AWS Secrets Manager. Prints ONLY Secret ARNs (never secret values) so no
# plaintext secrets ever enter Terraform state, Git, or shell history.
#
# Usage:
#   AWS_PROFILE=handrail-acct-a ./scripts/aws/seed-secrets-manager.sh --account=a --region=ap-south-1 --env=pilot
#   AWS_PROFILE=handrail-acct-b ./scripts/aws/seed-secrets-manager.sh --account=b --region=ap-south-1 --env=pilot
# =============================================================================
set -euo pipefail
umask 077

ACCOUNT=""
REGION="ap-south-1"
ENV_NAME="pilot"

for arg in "$@"; do
  case "$arg" in
    --account=a|--account=b) ACCOUNT="${arg#--account=}" ;;
    --region=*) REGION="${arg#--region=}" ;;
    --env=*) ENV_NAME="${arg#--env=}" ;;
    -h|--help)
      echo "Usage: $0 --account=a|b [--region=ap-south-1] [--env=pilot]"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      exit 1
      ;;
  esac
done

if [ -z "$ACCOUNT" ]; then
  echo "ERROR: --account=a or --account=b is required." >&2
  exit 1
fi

command -v aws >/dev/null 2>&1 || { echo "ERROR: aws CLI v2 is required." >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "ERROR: openssl is required." >&2; exit 1; }

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT INT TERM

upsert_secret_string() {
  local name="$1"
  local value="$2"
  local arn
  if aws secretsmanager describe-secret --secret-id "$name" --region "$REGION" >/dev/null 2>&1; then
    arn="$(aws secretsmanager describe-secret --secret-id "$name" --region "$REGION" --query ARN --output text)"
    echo "  EXISTS (preserved): ${name} => ${arn}"
  else
    arn="$(aws secretsmanager create-secret --name "$name" --region "$REGION" --secret-string "$value" --query ARN --output text)"
    echo "  CREATED           : ${name} => ${arn}"
  fi
}

PREFIX="handrail/${ENV_NAME}/acct-${ACCOUNT}"

if [ "$ACCOUNT" = "a" ]; then
  echo "Seeding Account A runtime secrets under ${PREFIX}/..."
  openssl genpkey -algorithm ED25519 -out "${TMP_DIR}/cp_signing_private.pem" 2>/dev/null
  openssl pkey -in "${TMP_DIR}/cp_signing_private.pem" -pubout -out "${TMP_DIR}/cp_signing_public.pem" 2>/dev/null

  upsert_secret_string "${PREFIX}/cookie_secret" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/csrf_secret" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/notification_key_hex" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/oidc_secret_encryption_key" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/signing_private_key" "$(cat "${TMP_DIR}/cp_signing_private.pem")"
  upsert_secret_string "${PREFIX}/signing_public_key" "$(cat "${TMP_DIR}/cp_signing_public.pem")"
  upsert_secret_string "${PREFIX}/checkpoint_service_token" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/database_url" "REPLACE_WITH_HANDRAIL_CP_RUNTIME_POSTGRES_DSN_AFTER_RDS_PROVISION"
  echo ""
  echo "NOTE: After RDS provisions and db:migrate runs, update ${PREFIX}/database_url with the handrail_cp_runtime DSN (never the master user)."
else
  echo "Seeding Account B runtime secrets under ${PREFIX}/..."
  upsert_secret_string "${PREFIX}/checkpoint_auth_token" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/witness_auth_token" "$(openssl rand -hex 32)"
  upsert_secret_string "${PREFIX}/checkpoint_database_url" "REPLACE_WITH_CHECKPOINT_POSTGRES_DSN_AFTER_RDS_PROVISION"
  upsert_secret_string "${PREFIX}/witness_database_url" "REPLACE_WITH_WITNESS_POSTGRES_DSN_AFTER_RDS_PROVISION"
  upsert_secret_string "${PREFIX}/witness_trusted_log_keys" "[]"
  echo ""
  echo "NOTE: Sync Account A checkpoint_service_token with Account B checkpoint_auth_token via out-of-band Secrets Manager update, and populate witness_trusted_log_keys from Account B KMS GetPublicKey."
fi
