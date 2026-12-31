#!/usr/bin/env bash
# =============================================================================
# Handrail Phase B — AWS Remote State, Immutable ECR & D5 Control Bucket Bootstrap
# =============================================================================
# Idempotently provisions prerequisites for Account A (Control Plane) or
# Account B (Evidence Security Domain) before running Terraform in infra/aws/.
#
# Usage:
#   AWS_PROFILE=handrail-acct-a ./scripts/aws/bootstrap-state-and-ecr.sh --account=a --region=ap-south-1 --env=pilot
#   AWS_PROFILE=handrail-acct-b ./scripts/aws/bootstrap-state-and-ecr.sh --account=b --region=ap-south-1 --env=pilot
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

AWS_ACCOUNT_ID="$(aws sts get-caller-identity --region "$REGION" --query Account --output text)"
STATE_BUCKET="handrail-tfstate-${ENV_NAME}-acct-${ACCOUNT}-${AWS_ACCOUNT_ID}"
LOCK_TABLE="handrail-tflock-${ENV_NAME}-acct-${ACCOUNT}"

echo "[1/4] Verified AWS caller account=${AWS_ACCOUNT_ID} region=${REGION} domain=account-${ACCOUNT}"

ensure_hardened_bucket() {
  local bucket="$1"
  local object_lock="${2:-false}"

  if ! aws s3api head-bucket --bucket "$bucket" --region "$REGION" 2>/dev/null; then
    local create_args=(--bucket "$bucket" --region "$REGION")
    if [ "$REGION" != "us-east-1" ]; then
      create_args+=(--create-bucket-configuration "LocationConstraint=${REGION}")
    fi
    if [ "$object_lock" = "true" ]; then
      create_args+=(--object-lock-enabled-for-bucket)
    fi
    aws s3api create-bucket "${create_args[@]}" >/dev/null
    echo "  Created S3 bucket: $bucket (object_lock=$object_lock)"
  else
    echo "  Exists S3 bucket : $bucket"
  fi

  aws s3api put-public-access-block \
    --bucket "$bucket" \
    --public-access-block-configuration \
      BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true

  aws s3api put-bucket-versioning \
    --bucket "$bucket" \
    --versioning-configuration Status=Enabled

  aws s3api put-bucket-encryption \
    --bucket "$bucket" \
    --server-side-encryption-configuration \
      '{"Rules":[{"ApplyServerSideEncryptionByDefault":{"SSEAlgorithm":"AES256"}}]}'

  local tls_policy
  tls_policy="$(cat <<EOF
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Sid": "DenyInsecureTransport",
      "Effect": "Deny",
      "Principal": "*",
      "Action": "s3:*",
      "Resource": [
        "arn:aws:s3:::${bucket}",
        "arn:aws:s3:::${bucket}/*"
      ],
      "Condition": {
        "Bool": { "aws:SecureTransport": "false" }
      }
    }
  ]
}
EOF
)"
  aws s3api put-bucket-policy --bucket "$bucket" --policy "$tls_policy"
}

echo "[2/4] Bootstrapping encrypted Terraform remote state bucket & DynamoDB lock table..."
ensure_hardened_bucket "$STATE_BUCKET" "false"

if ! aws dynamodb describe-table --table-name "$LOCK_TABLE" --region "$REGION" >/dev/null 2>&1; then
  aws dynamodb create-table \
    --region "$REGION" \
    --table-name "$LOCK_TABLE" \
    --attribute-definitions AttributeName=LockID,AttributeType=S \
    --key-schema AttributeName=LockID,KeyType=HASH \
    --billing-mode PAY_PER_REQUEST \
    --sse-specification Enabled=true >/dev/null
  aws dynamodb wait table-exists --table-name "$LOCK_TABLE" --region "$REGION"
  echo "  Created DynamoDB lock table: $LOCK_TABLE"
else
  echo "  Exists DynamoDB lock table : $LOCK_TABLE"
fi

echo "[3/4] Bootstrapping immutable-tag, scan-on-push ECR repositories..."
if [ "$ACCOUNT" = "a" ]; then
  REPOS=("handrail/control-plane-api" "handrail/workers" "handrail/web")
else
  REPOS=("handrail/checkpoint-service")
fi

for repo in "${REPOS[@]}"; do
  if ! aws ecr describe-repositories --repository-names "$repo" --region "$REGION" >/dev/null 2>&1; then
    aws ecr create-repository \
      --region "$REGION" \
      --repository-name "$repo" \
      --image-tag-mutability IMMUTABLE \
      --image-scanning-configuration scanOnPush=true \
      --encryption-configuration encryptionType=KMS >/dev/null
    echo "  Created ECR repo: ${AWS_ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/${repo}"
  else
    echo "  Exists ECR repo : ${AWS_ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com/${repo}"
  fi
done

echo "[4/4] Finalizing account-specific prerequisites..."
if [ "$ACCOUNT" = "b" ]; then
  D5_CONTROL_BUCKET="handrail-d5-control-${ENV_NAME}-${AWS_ACCOUNT_ID}"
  # Object Lock enabled with NO default retention so D5-3-CONTROL can verify
  # unlocked version delete (204) vs COMPLIANCE version delete denial (403).
  ensure_hardened_bucket "$D5_CONTROL_BUCKET" "true"
  echo "  D5 Control Bucket (HANDRAIL_D5_CONTROL_BUCKET): ${D5_CONTROL_BUCKET}"
fi

echo ""
echo "Bootstrap COMPLETE for Account ${ACCOUNT} (${AWS_ACCOUNT_ID}):"
echo "  terraform init \\"
echo "    -backend-config=\"bucket=${STATE_BUCKET}\" \\"
echo "    -backend-config=\"key=handrail/${ENV_NAME}/account-${ACCOUNT}.tfstate\" \\"
echo "    -backend-config=\"region=${REGION}\" \\"
echo "    -backend-config=\"dynamodb_table=${LOCK_TABLE}\""
