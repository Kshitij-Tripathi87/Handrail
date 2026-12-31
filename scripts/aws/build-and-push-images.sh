#!/usr/bin/env bash
# =============================================================================
# Handrail Phase B — Build & Push Digest-Pinned Container Images to AWS ECR
# =============================================================================
# Builds hardened Node 24 images from deploy/compose/Dockerfile.* and prints
# immutable `@sha256:...` ECR URIs for infra/aws/environments/*/terraform.tfvars.
#
# Usage:
#   AWS_PROFILE=handrail-acct-a ./scripts/aws/build-and-push-images.sh --account=a --region=ap-south-1
#   AWS_PROFILE=handrail-acct-b ./scripts/aws/build-and-push-images.sh --account=b --region=ap-south-1
# =============================================================================
set -euo pipefail

ACCOUNT=""
REGION="ap-south-1"
PLATFORM="linux/amd64"

for arg in "$@"; do
  case "$arg" in
    --account=a|--account=b) ACCOUNT="${arg#--account=}" ;;
    --region=*) REGION="${arg#--region=}" ;;
    --platform=*) PLATFORM="${arg#--platform=}" ;;
    -h|--help)
      echo "Usage: $0 --account=a|b [--region=ap-south-1] [--platform=linux/amd64]"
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
command -v docker >/dev/null 2>&1 || { echo "ERROR: docker is required." >&2; exit 1; }

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
GIT_SHA="$(git -C "$REPO_ROOT" rev-parse --short=12 HEAD)"
AWS_ACCOUNT_ID="$(aws sts get-caller-identity --region "$REGION" --query Account --output text)"
REGISTRY="${AWS_ACCOUNT_ID}.dkr.ecr.${REGION}.amazonaws.com"

aws ecr get-login-password --region "$REGION" \
  | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null

build_and_push() {
  local repo="$1"
  local dockerfile="$2"
  local tag="${REGISTRY}/${repo}:${GIT_SHA}"
  echo "Building ${tag} (${dockerfile})..."
  docker build --platform "$PLATFORM" -f "${REPO_ROOT}/${dockerfile}" -t "$tag" "$REPO_ROOT"
  docker push "$tag" >/dev/null
  local digest
  digest="$(aws ecr describe-images \
    --region "$REGION" \
    --repository-name "$repo" \
    --image-ids "imageTag=${GIT_SHA}" \
    --query 'imageDetails[0].imageDigest' \
    --output text)"
  echo "PINNED_URI ${repo} = ${REGISTRY}/${repo}@${digest}"
}

if [ "$ACCOUNT" = "a" ]; then
  build_and_push "handrail/control-plane-api" "deploy/compose/Dockerfile.control-plane"
  build_and_push "handrail/workers" "deploy/compose/Dockerfile.workers"
  build_and_push "handrail/web" "deploy/compose/Dockerfile.web"
else
  build_and_push "handrail/checkpoint-service" "deploy/compose/Dockerfile.checkpoint-service"
fi
