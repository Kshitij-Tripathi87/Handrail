# =============================================================================
# Handrail Account B — Evidence Security Domain Environment (Terraform Root)
# =============================================================================
# Independently administered AWS Account B (ADR-015, D2/D5):
#   - Private-only VPC (ZERO public subnets, ZERO Internet Gateway)
#   - Dedicated Ed25519 KMS signing key (ECC_NIST_EDWARDS25519)
#   - Separate symmetric SSE-KMS key for S3 Object Lock COMPLIANCE archive
#   - S3 Object Lock COMPLIANCE bucket (>= 90-day retention, prevent_destroy) + CloudTrail
#   - Cross-account SQS FIFO ingestion queue + DLQ (Account A = SendMessage only)
#   - Dedicated private RDS PostgreSQL 16 for Checkpoint Service log state
#   - Independent Witness (separate KMS key, separate RDS PostgreSQL 16, separate IAM)
# =============================================================================

terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }

  # Configure with -backend-config at init time (separate Account B state bucket)
  backend "s3" {
    encrypt = true
  }
}

provider "aws" {
  region = var.aws_region
  default_tags {
    tags = {
      Project     = "handrail"
      Environment = var.environment_name
      TrustDomain = "account-b-evidence-security"
      ManagedBy   = "terraform"
    }
  }
}

variable "aws_region" {
  type    = string
  default = "ap-south-1"
}

variable "environment_name" {
  type    = string
  default = "pilot"
}

variable "availability_zones" {
  type    = list(string)
  default = ["ap-south-1a", "ap-south-1b"]
}

variable "archive_bucket_name" {
  type        = string
  description = "Globally unique S3 bucket name for COMPLIANCE WORM archive"
}

variable "retention_days" {
  type    = number
  default = 90
}

variable "account_a_publisher_role_arn" {
  type        = string
  description = "Output workers_publisher_role_arn from Account A"
}

variable "security_admin_role_arn" {
  type        = string
  description = "Account B Security Administrator IAM role ARN (distinct from Account A admins)"
}

variable "checkpoint_service_image_uri" {
  type        = string
  description = "Digest-pinned ECR URI for @handrail/checkpoint-service"
}

variable "witness_trust_domain" {
  type    = string
  default = "independent_external"
}

variable "secret_arns" {
  type = object({
    checkpoint_database_url  = string
    checkpoint_auth_token    = string
    witness_database_url     = string
    witness_auth_token       = string
    witness_trusted_log_keys = string
  })
}

locals {
  name_prefix = "handrail-${var.environment_name}-acct-b"
}

data "aws_caller_identity" "current" {}

module "networking" {
  source                = "../../modules/networking"
  name_prefix           = local.name_prefix
  vpc_cidr              = "10.50.0.0/16"
  availability_zones    = var.availability_zones
  create_public_subnets = false
}

resource "aws_kms_key" "ecs_logs" {
  description             = "${local.name_prefix} Account B CloudWatch logs KMS key"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountBRoot"
        Effect    = "Allow"
        Principal = { AWS = "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root" }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "AllowCloudWatchLogs"
        Effect    = "Allow"
        Principal = { Service = "logs.${var.aws_region}.amazonaws.com" }
        Action    = ["kms:Encrypt", "kms:Decrypt", "kms:ReEncrypt*", "kms:GenerateDataKey*", "kms:DescribeKey"]
        Resource  = "*"
      }
    ]
  })
}

resource "aws_ecs_cluster" "this" {
  name = "${local.name_prefix}-cluster"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_iam_role" "checkpoint_task" {
  name = "${local.name_prefix}-checkpoint-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role" "checkpoint_exec" {
  name = "${local.name_prefix}-checkpoint-exec-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "checkpoint_exec_managed" {
  role       = aws_iam_role.checkpoint_exec.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "checkpoint_exec_secrets" {
  name = "${local.name_prefix}-checkpoint-exec-secrets"
  role = aws_iam_role.checkpoint_exec.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["secretsmanager:GetSecretValue"]
      Resource = [
        var.secret_arns.checkpoint_database_url,
        var.secret_arns.checkpoint_auth_token,
        var.secret_arns.witness_auth_token
      ]
    }]
  })
}

module "evidence_kms" {
  source                      = "../../modules/evidence-kms"
  name_prefix                 = local.name_prefix
  checkpoint_service_role_arn = aws_iam_role.checkpoint_task.arn
  security_admin_role_arn     = var.security_admin_role_arn
}

module "evidence_archive" {
  source                      = "../../modules/evidence-archive"
  name_prefix                 = local.name_prefix
  bucket_name                 = var.archive_bucket_name
  sse_kms_key_arn             = module.evidence_kms.archive_sse_key_arn
  checkpoint_service_role_arn = aws_iam_role.checkpoint_task.arn
  retention_days              = var.retention_days
}

module "evidence_queue" {
  source                       = "../../modules/evidence-queue"
  name_prefix                  = local.name_prefix
  account_a_publisher_role_arn = var.account_a_publisher_role_arn
  checkpoint_service_role_arn  = aws_iam_role.checkpoint_task.arn
}

module "checkpoint_ecs" {
  source             = "../../modules/ecs-service"
  name_prefix        = local.name_prefix
  service_name       = "checkpoint-service"
  cluster_arn        = aws_ecs_cluster.this.arn
  vpc_id             = module.networking.vpc_id
  vpc_cidr           = module.networking.vpc_cidr
  subnet_ids         = module.networking.private_app_subnet_ids
  image_uri          = var.checkpoint_service_image_uri
  container_port     = 3002
  command            = ["node", "dist/main.js"]
  cpu                = 512
  memory             = 1024
  desired_count      = 2
  task_role_arn      = aws_iam_role.checkpoint_task.arn
  execution_role_arn = aws_iam_role.checkpoint_exec.arn
  log_kms_key_arn    = aws_kms_key.ecs_logs.arn

  environment = {
    NODE_ENV                          = "production"
    PORT                              = "3002"
    AWS_REGION                        = var.aws_region
    HANDRAIL_CHECKPOINT_MODE          = "production_aws"
    HANDRAIL_CHECKPOINT_LOG_ID        = "handrail-${var.environment_name}-log-v1"
    HANDRAIL_CHECKPOINT_KMS_KEY_ID    = module.evidence_kms.checkpoint_signing_key_arn
    HANDRAIL_ARCHIVE_BUCKET           = module.evidence_archive.archive_bucket_name
    HANDRAIL_ARCHIVE_SSE_KMS_KEY_ID   = module.evidence_kms.archive_sse_key_arn
    HANDRAIL_CHECKPOINT_SQS_QUEUE_URL = module.evidence_queue.queue_url
    HANDRAIL_WITNESS_ID               = "${local.name_prefix}-witness-v1"
    HANDRAIL_WITNESS_TRUST_DOMAIN     = var.witness_trust_domain
    HANDRAIL_WITNESS_URL              = "https://witness.internal:3003"
  }

  secrets = {
    CHECKPOINT_DATABASE_URL        = var.secret_arns.checkpoint_database_url
    HANDRAIL_CHECKPOINT_AUTH_TOKEN = var.secret_arns.checkpoint_auth_token
    HANDRAIL_WITNESS_AUTH_TOKEN    = var.secret_arns.witness_auth_token
  }
}

module "checkpoint_db" {
  source                     = "../../modules/rds-postgres"
  name_prefix                = "${local.name_prefix}-ckpt"
  vpc_id                     = module.networking.vpc_id
  subnet_ids                 = module.networking.private_data_subnet_ids
  allowed_security_group_ids = [module.checkpoint_ecs.security_group_id]
  db_name                    = "handrail_checkpoints"
  instance_class             = "db.t4g.small"
  multi_az                   = true
  backup_retention_period    = 35
}

module "witness" {
  source                              = "../../modules/witness"
  name_prefix                         = local.name_prefix
  cluster_arn                         = aws_ecs_cluster.this.arn
  vpc_id                              = module.networking.vpc_id
  vpc_cidr                            = module.networking.vpc_cidr
  app_subnet_ids                      = module.networking.private_app_subnet_ids
  data_subnet_ids                     = module.networking.private_data_subnet_ids
  image_uri                           = var.checkpoint_service_image_uri
  checkpoint_service_sg_id            = module.checkpoint_ecs.security_group_id
  witness_auth_token_secret_arn       = var.secret_arns.witness_auth_token
  witness_database_url_secret_arn     = var.secret_arns.witness_database_url
  witness_trusted_log_keys_secret_arn = var.secret_arns.witness_trusted_log_keys
  witness_trust_domain                = var.witness_trust_domain
  security_admin_role_arn             = var.security_admin_role_arn
  log_kms_key_arn                     = aws_kms_key.ecs_logs.arn
}

module "observability" {
  source                    = "../../modules/observability"
  name_prefix               = local.name_prefix
  rds_instance_identifier   = "${local.name_prefix}-ckpt-pg16"
  sqs_dlq_name              = module.evidence_queue.dlq_name
  checkpoint_log_group_name = module.checkpoint_ecs.log_group_name
}

output "checkpoint_signing_key_arn" {
  value = module.evidence_kms.checkpoint_signing_key_arn
}

output "archive_sse_key_arn" {
  value = module.evidence_kms.archive_sse_key_arn
}

output "archive_bucket_name" {
  value = module.evidence_archive.archive_bucket_name
}

output "sqs_queue_url" {
  value = module.evidence_queue.queue_url
}

output "sqs_queue_arn" {
  value = module.evidence_queue.queue_arn
}

output "witness_kms_key_arn" {
  value = module.witness.witness_kms_key_arn
}

output "cloudtrail_arn" {
  value = module.evidence_archive.cloudtrail_arn
}
