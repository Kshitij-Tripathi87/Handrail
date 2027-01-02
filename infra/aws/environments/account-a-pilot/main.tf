# =============================================================================
# Handrail Account A — Pilot Control Plane Environment (Terraform Root)
# =============================================================================
# Hosts:
#   - Private VPC with VPC Flow Logs & AWS Service VPC Endpoints
#   - Multi-AZ RDS PostgreSQL 16 (encrypted, IAM auth, forced SSL, zero public IP)
#   - Hardened ECS Fargate services: control-plane-api, control-plane-workers, web
#   - CloudWatch SLO dashboard & KMS-encrypted SNS alert topic
#
# Strict Trust Boundaries:
#   - ZERO Account B KMS signing keys
#   - ZERO S3 Object Lock bucket delete/admin permissions
#   - ZERO customer target database credentials or network routes
# =============================================================================

terraform {
  required_version = ">= 1.9.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.80"
    }
  }

  # Configure with -backend-config at init time (separate Account A state bucket)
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
      TrustDomain = "account-a-control-plane"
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

variable "api_image_uri" {
  type        = string
  description = "Digest-pinned ECR URI for @handrail/control-plane-api"
}

variable "workers_image_uri" {
  type        = string
  description = "Digest-pinned ECR URI for @handrail/workers"
}

variable "web_image_uri" {
  type        = string
  description = "Digest-pinned ECR URI for @handrail/web"
}

variable "checkpoint_service_url" {
  type        = string
  description = "PrivateLink HTTPS URL for Account B Checkpoint Service"
}

variable "account_b_sqs_queue_arn" {
  type        = string
  description = "Account B SQS FIFO ARN (publisher role granted sqs:SendMessage only)"
}

variable "oidc_issuer" {
  type = string
}

variable "oidc_client_id" {
  type = string
}

variable "oidc_redirect_uri" {
  type = string
}

variable "email_relay_url" {
  type = string
}

variable "email_from" {
  type = string
}

variable "secret_arns" {
  type = object({
    database_url               = string
    cookie_secret              = string
    csrf_secret                = string
    signing_private_key        = string
    signing_public_key         = string
    notification_key_hex       = string
    oidc_secret_encryption_key = string
    checkpoint_service_token   = string
  })
  description = "AWS Secrets Manager ARNs for runtime secrets (values never stored in Terraform state)"
}

locals {
  name_prefix = "handrail-${var.environment_name}-acct-a"
}

data "aws_caller_identity" "current" {}

module "networking" {
  source                = "../../modules/networking"
  name_prefix           = local.name_prefix
  vpc_cidr              = "10.40.0.0/16"
  availability_zones    = var.availability_zones
  create_public_subnets = true
}

resource "aws_kms_key" "ecs_logs" {
  description             = "${local.name_prefix} ECS CloudWatch logs KMS key"
  deletion_window_in_days = 30
  enable_key_rotation     = true

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "AccountARoot"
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

resource "aws_iam_role" "ecs_execution" {
  name = "${local.name_prefix}-ecs-exec-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy_attachment" "ecs_exec_managed" {
  role       = aws_iam_role.ecs_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "ecs_exec_secrets" {
  name = "${local.name_prefix}-ecs-exec-secrets"
  role = aws_iam_role.ecs_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["secretsmanager:GetSecretValue"]
      Resource = values(var.secret_arns)
    }]
  })
}

resource "aws_iam_role" "api_task" {
  name = "${local.name_prefix}-api-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role" "workers_task" {
  name = "${local.name_prefix}-workers-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
}

# Account A Workers may ONLY send opaque leaf commitments to Account B's SQS FIFO queue.
resource "aws_iam_role_policy" "workers_send_checkpoint" {
  name = "${local.name_prefix}-workers-send-checkpoint"
  role = aws_iam_role.workers_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:SendMessage"]
      Resource = var.account_b_sqs_queue_arn
    }]
  })
}

module "api" {
  source             = "../../modules/ecs-service"
  name_prefix        = local.name_prefix
  service_name       = "control-plane-api"
  cluster_arn        = aws_ecs_cluster.this.arn
  vpc_id             = module.networking.vpc_id
  vpc_cidr           = module.networking.vpc_cidr
  subnet_ids         = module.networking.private_app_subnet_ids
  image_uri          = var.api_image_uri
  container_port     = 3000
  cpu                = 512
  memory             = 1024
  desired_count      = 2
  task_role_arn      = aws_iam_role.api_task.arn
  execution_role_arn = aws_iam_role.ecs_execution.arn
  log_kms_key_arn    = aws_kms_key.ecs_logs.arn

  environment = {
    NODE_ENV                               = "production"
    PORT                                   = "3000"
    HANDRAIL_COOKIE_SECURE                 = "true"
    HANDRAIL_ALLOW_PRODUCTION_APPROVALS    = "false"
    HANDRAIL_NOTIFICATION_PROVIDER         = "https_email_relay"
    HANDRAIL_EMAIL_RELAY_URL               = var.email_relay_url
    HANDRAIL_EMAIL_FROM                    = var.email_from
    HANDRAIL_OIDC_ISSUER                   = var.oidc_issuer
    HANDRAIL_OIDC_CLIENT_ID                = var.oidc_client_id
    HANDRAIL_OIDC_REDIRECT_URI             = var.oidc_redirect_uri
    HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN = "true"
  }

  secrets = {
    DATABASE_URL                        = var.secret_arns.database_url
    COOKIE_SECRET                       = var.secret_arns.cookie_secret
    CSRF_SECRET                         = var.secret_arns.csrf_secret
    HANDRAIL_SIGNING_PRIVATE_KEY        = var.secret_arns.signing_private_key
    HANDRAIL_SIGNING_PUBLIC_KEY         = var.secret_arns.signing_public_key
    HANDRAIL_NOTIFICATION_KEY_HEX       = var.secret_arns.notification_key_hex
    HANDRAIL_OIDC_SECRET_ENCRYPTION_KEY = var.secret_arns.oidc_secret_encryption_key
  }
}

module "workers" {
  source             = "../../modules/ecs-service"
  name_prefix        = local.name_prefix
  service_name       = "control-plane-workers"
  cluster_arn        = aws_ecs_cluster.this.arn
  vpc_id             = module.networking.vpc_id
  vpc_cidr           = module.networking.vpc_cidr
  subnet_ids         = module.networking.private_app_subnet_ids
  image_uri          = var.workers_image_uri
  container_port     = 3001
  cpu                = 512
  memory             = 1024
  desired_count      = 2
  task_role_arn      = aws_iam_role.workers_task.arn
  execution_role_arn = aws_iam_role.ecs_execution.arn
  log_kms_key_arn    = aws_kms_key.ecs_logs.arn

  environment = {
    NODE_ENV                         = "production"
    WORKER_HEALTH_PORT               = "3001"
    HANDRAIL_CHECKPOINT_SERVICE_URL  = var.checkpoint_service_url
  }

  secrets = {
    DATABASE_URL                      = var.secret_arns.database_url
    HANDRAIL_CHECKPOINT_SERVICE_TOKEN = var.secret_arns.checkpoint_service_token
  }
}

module "web" {
  source             = "../../modules/ecs-service"
  name_prefix        = local.name_prefix
  service_name       = "control-plane-web"
  cluster_arn        = aws_ecs_cluster.this.arn
  vpc_id             = module.networking.vpc_id
  vpc_cidr           = module.networking.vpc_cidr
  subnet_ids         = module.networking.private_app_subnet_ids
  image_uri          = var.web_image_uri
  container_port     = 8080
  cpu                = 256
  memory             = 512
  desired_count      = 2
  task_role_arn      = aws_iam_role.api_task.arn
  execution_role_arn = aws_iam_role.ecs_execution.arn
  log_kms_key_arn    = aws_kms_key.ecs_logs.arn
}

module "control_plane_db" {
  source                     = "../../modules/rds-postgres"
  name_prefix                = "${local.name_prefix}-cp"
  vpc_id                     = module.networking.vpc_id
  subnet_ids                 = module.networking.private_data_subnet_ids
  allowed_security_group_ids = [module.api.security_group_id, module.workers.security_group_id]
  db_name                    = "handrail_control_plane"
  instance_class             = "db.t4g.medium"
  multi_az                   = true
  backup_retention_period    = 35
}

module "observability" {
  source                  = "../../modules/observability"
  name_prefix             = local.name_prefix
  rds_instance_identifier = "${local.name_prefix}-cp-pg16"
  workers_log_group_name  = module.workers.log_group_name
}

output "vpc_id" {
  value = module.networking.vpc_id
}

output "ecs_cluster_arn" {
  value = aws_ecs_cluster.this.arn
}

output "workers_publisher_role_arn" {
  value       = aws_iam_role.workers_task.arn
  description = "Pass this role ARN into Account B evidence-queue module"
}

output "rds_endpoint" {
  value = module.control_plane_db.endpoint
}

output "ops_alerts_sns_topic_arn" {
  value = module.observability.sns_topic_arn
}
