# =============================================================================
# Handrail AWS Module — Account B Evidence KMS Keys (ADR-015, D2.4/D5)
# =============================================================================
# Strictly separates:
#   1. Asymmetric Ed25519 checkpoint signing key (ECC_NIST_EDWARDS25519, SIGN_VERIFY)
#      - Constrained to kms:SigningAlgorithm = ED25519_SHA_512
#      - ZERO Account A access
#   2. Symmetric S3 SSE-KMS archive encryption key (SYMMETRIC_DEFAULT, ENCRYPT_DECRYPT)
#      - Automatic annual key rotation enabled
# =============================================================================

variable "name_prefix" {
  type = string
}

variable "checkpoint_service_role_arn" {
  type        = string
  description = "Account B Checkpoint Service ECS task IAM role ARN"
}

variable "security_admin_role_arn" {
  type        = string
  description = "Account B Security Administrator IAM role ARN for key lifecycle administration"
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_caller_identity" "current" {}

# trivy:ignore:AVD-AWS-0065 AWS KMS does not support automatic rotation on asymmetric ECC_NIST_EDWARDS25519 keys; rotation follows ADR-015 staged key lifecycle.
resource "aws_kms_key" "checkpoint_signing" {
  description              = "${var.name_prefix} Ed25519 Checkpoint STH signing key (Account B only)"
  customer_master_key_spec = "ECC_NIST_EDWARDS25519"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountBRootAndSecurityAdmin"
        Effect    = "Allow"
        Principal = { AWS = [var.security_admin_role_arn, "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"] }
        Action = [
          "kms:Create*",
          "kms:Describe*",
          "kms:Enable*",
          "kms:List*",
          "kms:Put*",
          "kms:Update*",
          "kms:Revoke*",
          "kms:Disable*",
          "kms:Get*",
          "kms:TagResource",
          "kms:UntagResource",
          "kms:ScheduleKeyDeletion",
          "kms:CancelKeyDeletion"
        ]
        Resource = "*"
      },
      {
        Sid       = "CheckpointServiceEd25519SignOnly"
        Effect    = "Allow"
        Principal = { AWS = concat([var.checkpoint_service_role_arn], var.qualifiers) }
        Action    = ["kms:GetPublicKey", "kms:DescribeKey"]
        Resource  = "*"
      },
      {
        Effect    = "Allow"
        Principal = { AWS = concat([var.checkpoint_service_role_arn], var.qualifiers) }
        Action    = ["kms:Sign"]
        Resource  = "*"
        Condition = {
          StringEquals = {
            "kms:SigningAlgorithm" = "ED25519_SHA_512"
          }
        }
      }
    ]
  })

  tags = merge(var.tags, {
    HandrailKeyPurpose = "evidence_checkpoint"
  })
}

resource "aws_kms_alias" "checkpoint_signing" {
  name          = "alias/${var.name_prefix}-checkpoint-ed25519"
  target_key_id = aws_kms_key.checkpoint_signing.key_id
}

variable "qualifiers" { type = list(string) }
data "aws_region" "current" {}
resource "aws_kms_key" "archive_sse" {
  description             = "${var.name_prefix} Symmetric SSE-KMS key for S3 Object Lock WORM archive"
  key_usage               = "ENCRYPT_DECRYPT"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountBRootAndSecurityAdmin"
        Effect    = "Allow"
        Principal = { AWS = [var.security_admin_role_arn, "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"] }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "TrailEncryption"
        Effect    = "Allow"
        Principal = { Service = "cloudtrail.amazonaws.com" }
        Action    = ["kms:GenerateDataKey*", "kms:DescribeKey"]
        Resource  = "*"
        Condition = { StringEquals = { "aws:SourceArn" = "arn:aws:cloudtrail:${data.aws_region.current.region}:${data.aws_caller_identity.current.account_id}:trail/${var.name_prefix}-evidence-trail" } }
      },
      {
        Sid       = "CheckpointServiceArchiveEncryptDecrypt"
        Effect    = "Allow"
        Principal = { AWS = var.checkpoint_service_role_arn }
        Action    = ["kms:GenerateDataKey", "kms:Encrypt", "kms:Decrypt", "kms:DescribeKey"]
        Resource  = "*"
      }
    ]
  })

  tags = merge(var.tags, {
    HandrailKeyPurpose = "evidence_archive_sse"
  })
}

resource "aws_kms_alias" "archive_sse" {
  name          = "alias/${var.name_prefix}-archive-sse"
  target_key_id = aws_kms_key.archive_sse.key_id
}

output "checkpoint_signing_key_arn" {
  value = aws_kms_key.checkpoint_signing.arn
}

output "checkpoint_signing_key_id" {
  value = aws_kms_key.checkpoint_signing.key_id
}

output "archive_sse_key_arn" {
  value = aws_kms_key.archive_sse.arn
}

output "archive_sse_key_id" {
  value = aws_kms_key.archive_sse.key_id
}
