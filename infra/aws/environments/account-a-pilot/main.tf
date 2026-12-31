# =============================================================================
# Handrail Account A — Pilot Control Plane Environment (Terraform Root)
# =============================================================================
# Hosts:
#   - Private ALB with VPC Flow Logs & AWS Service VPC Endpoints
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
  required_version = ">= 1.12.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.21"
    }
  }

  # Configure with -backend-config at init time (separate Account A state bucket)
  backend "s3" {
    encrypt      = true
    use_lockfile = true
  }
}

provider "aws" {
  allowed_account_ids = [var.account_id]
  region              = var.aws_region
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
  validation {
    condition     = var.environment_name == var.profile
    error_message = "Use a separate environment and backend key per profile."
  }
}

variable "availability_zones" {
  type    = list(string)
  default = ["ap-south-1a", "ap-south-1b"]
}

variable "api_image_uri" {
  default = null

  type        = string
  description = "Digest-pinned ECR URI for @handrail/control-plane-api"
}

variable "workers_image_uri" {
  default = null

  type        = string
  description = "Digest-pinned ECR URI for @handrail/workers"
}

variable "web_image_uri" {
  default = null

  type        = string
  description = "Digest-pinned ECR URI for @handrail/web"
}

variable "checkpoint_service_url" {
  validation {
    condition     = local.bootstrap || can(regex("^https://[a-zA-Z0-9.-]+$", var.checkpoint_service_url))
    error_message = "Use the private HTTPS origin without a trailing slash."
  }
  default = null

  type        = string
  description = "Private peered HTTPS origin for Account B Checkpoint Service"
}

variable "account_b_sqs_queue_arn" {
  default = null

  type        = string
  description = "Account B SQS FIFO ARN (publisher role granted sqs:SendMessage only)"
}

variable "oidc_issuer" {
  default = null

  type = string
}

variable "oidc_client_id" {
  default = null

  type = string
}

variable "oidc_redirect_uri" {
  default = null

  type = string
}

variable "email_relay_url" {
  default = null

  type = string
}

variable "email_from" {
  default = null

  type = string
}

variable "secret_arns" {
  validation {
    condition     = local.bootstrap || try(alltrue([for arn in values(var.secret_arns) : startswith(arn, "arn:aws:secretsmanager:${var.aws_region}:${var.account_id}:secret:")]), false)
    error_message = "Use Secrets Manager ARNs from this account and region."
  }
  default = null

  type = object({
    edge_token               = string
    database_url             = string
    cookie_secret            = string
    csrf_secret              = string
    signing_private_key      = string
    signing_public_key       = string
    notification_key_hex     = string
    checkpoint_service_token = string
  })
  description = "AWS Secrets Manager ARNs for runtime secrets (values never stored in Terraform state)"
}

locals {
  name_prefix = "handrail-${var.environment_name}-acct-a"
}

data "aws_caller_identity" "current" {}

module "networking" {
  count                 = local.bootstrap ? 0 : 1
  source                = "../../modules/networking"
  name_prefix           = local.name_prefix
  vpc_cidr              = "10.40.0.0/16"
  availability_zones    = var.availability_zones
  create_public_subnets = true
}

resource "aws_kms_key" "ecs_logs" {
  count                   = local.bootstrap ? 0 : 1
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
  count = local.bootstrap ? 0 : 1
  name  = "${local.name_prefix}-cluster"
  setting {
    name  = "containerInsights"
    value = "enabled"
  }
}

resource "aws_iam_role" "ecs_execution" {
  count = local.bootstrap ? 0 : 1
  name  = "${local.name_prefix}-ecs-exec-role"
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
  count      = local.bootstrap ? 0 : 1
  role       = aws_iam_role.ecs_execution[0].name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "ecs_exec_secrets" {
  count = local.bootstrap ? 0 : 1
  name  = "${local.name_prefix}-ecs-exec-secrets"
  role  = aws_iam_role.ecs_execution[0].id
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
  count = local.bootstrap ? 0 : 1
  name  = "${local.name_prefix}-api-task-role"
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
  count = local.bootstrap ? 0 : 1
  name  = "${local.name_prefix}-workers-send-checkpoint"
  role  = aws_iam_role.workers_task.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["sqs:SendMessage"]
      Resource = var.account_b_sqs_queue_arn
      }, {
      Effect    = "Allow"
      Action    = ["kms:GenerateDataKey", "kms:Decrypt"]
      Resource  = var.pilot.queue_key_arn
      Condition = { StringEquals = { "kms:ViaService" = "sqs.${var.aws_region}.amazonaws.com" } }
    }]
  })
}

module "api" {
  count                      = local.bootstrap ? 0 : 1
  source                     = "../../modules/ecs-service"
  name_prefix                = local.name_prefix
  s3_prefix                  = module.networking[0].s3_prefix
  ingress_security_group_ids = [module.https[0].sg]
  target_group_arn           = module.https[0].targets["api"]
  https_destinations         = var.pilot.external_https_cidrs
  service_name               = "control-plane-api"
  cluster_arn                = aws_ecs_cluster.this[0].arn
  vpc_id                     = module.networking[0].vpc_id
  vpc_cidr                   = module.networking[0].vpc_cidr
  subnet_ids                 = module.networking[0].private_app_subnet_ids
  image_uri                  = var.api_image_uri
  container_port             = 3000
  cpu                        = 512
  memory                     = 1024
  desired_count              = var.start_services ? 2 : 0
  task_role_arn              = aws_iam_role.api_task[0].arn
  execution_role_arn         = aws_iam_role.ecs_execution[0].arn
  log_kms_key_arn            = aws_kms_key.ecs_logs[0].arn

  environment = {
    NODE_ENV                               = "production"
    PORT                                   = "3000"
    HANDRAIL_COOKIE_SECURE                 = "true"
    HANDRAIL_NOTIFICATION_PROVIDER         = "https_email_relay"
    HANDRAIL_EMAIL_RELAY_URL               = var.email_relay_url
    HANDRAIL_EMAIL_FROM                    = var.email_from
    HANDRAIL_OIDC_ISSUER                   = var.oidc_issuer
    HANDRAIL_OIDC_CLIENT_ID                = var.oidc_client_id
    HANDRAIL_OIDC_REDIRECT_URI             = var.oidc_redirect_uri
    HANDRAIL_OIDC_ALLOW_ORGANIZATION_ADMIN = "false"
    HANDRAIL_OIDC_ALLOWED_AUDITOR_GROUPS   = var.observer.groups
    HANDRAIL_TENANT_ID                     = var.observer.tenant
    HANDRAIL_EDGE_ID                       = var.observer.edge
    HANDRAIL_ENVIRONMENT_ID                = var.observer.environment
    HANDRAIL_PUBLIC_URL                    = "https://${var.ingress.hostname}"
  }

  secrets = {
    DATABASE_URL                  = var.secret_arns.database_url
    HANDRAIL_EDGE_TOKEN           = var.secret_arns.edge_token
    COOKIE_SECRET                 = var.secret_arns.cookie_secret
    CSRF_SECRET                   = var.secret_arns.csrf_secret
    HANDRAIL_SIGNING_PRIVATE_KEY  = var.secret_arns.signing_private_key
    HANDRAIL_SIGNING_PUBLIC_KEY   = var.secret_arns.signing_public_key
    HANDRAIL_NOTIFICATION_KEY_HEX = var.secret_arns.notification_key_hex
  }
}

module "workers" {
  count              = local.bootstrap ? 0 : 1
  source             = "../../modules/ecs-service"
  name_prefix        = local.name_prefix
  s3_prefix          = module.networking[0].s3_prefix
  https_destinations = ["10.50.0.0/16"]
  service_name       = "control-plane-workers"
  cluster_arn        = aws_ecs_cluster.this[0].arn
  vpc_id             = module.networking[0].vpc_id
  vpc_cidr           = module.networking[0].vpc_cidr
  subnet_ids         = module.networking[0].private_app_subnet_ids
  image_uri          = var.workers_image_uri
  container_port     = 3001
  cpu                = 512
  memory             = 1024
  desired_count      = var.start_services ? 2 : 0
  task_role_arn      = aws_iam_role.workers_task.arn
  execution_role_arn = aws_iam_role.ecs_execution[0].arn
  log_kms_key_arn    = aws_kms_key.ecs_logs[0].arn

  environment = {
    NODE_ENV                        = "production"
    WORKER_HEALTH_PORT              = "3001"
    HANDRAIL_CHECKPOINT_SERVICE_URL = var.checkpoint_service_url
  }

  secrets = {
    DATABASE_URL                      = var.secret_arns.database_url
    HANDRAIL_CHECKPOINT_SERVICE_TOKEN = var.secret_arns.checkpoint_service_token
  }
}

module "web" {
  count                      = local.bootstrap ? 0 : 1
  source                     = "../../modules/ecs-service"
  name_prefix                = local.name_prefix
  s3_prefix                  = module.networking[0].s3_prefix
  ingress_security_group_ids = [module.https[0].sg]
  target_group_arn           = module.https[0].targets["web"]
  service_name               = "control-plane-web"
  cluster_arn                = aws_ecs_cluster.this[0].arn
  vpc_id                     = module.networking[0].vpc_id
  vpc_cidr                   = module.networking[0].vpc_cidr
  subnet_ids                 = module.networking[0].private_app_subnet_ids
  image_uri                  = var.web_image_uri
  container_port             = 8080
  cpu                        = 256
  memory                     = 512
  desired_count              = var.start_services ? 2 : 0
  task_role_arn              = aws_iam_role.api_task[0].arn
  execution_role_arn         = aws_iam_role.ecs_execution[0].arn
  log_kms_key_arn            = aws_kms_key.ecs_logs[0].arn
}

module "control_plane_db" {
  count                      = local.bootstrap ? 0 : 1
  source                     = "../../modules/rds-postgres"
  name_prefix                = "${local.name_prefix}-cp"
  vpc_id                     = module.networking[0].vpc_id
  subnet_ids                 = module.networking[0].private_data_subnet_ids
  allowed_security_group_ids = [module.api[0].security_group_id, module.workers[0].security_group_id]
  db_name                    = "handrail_control_plane"
  instance_class             = "db.t4g.medium"
  multi_az                   = true
  backup_retention_period    = 35
}

module "observability" {
  count                   = local.bootstrap ? 0 : 1
  source                  = "../../modules/observability"
  name_prefix             = local.name_prefix
  rds_instance_identifier = "${local.name_prefix}-cp-pg16"
  workers_log_group_name  = module.workers[0].log_group_name
}

output "vpc_id" {
  value = local.bootstrap ? null : module.networking[0].vpc_id
}

output "ecs_cluster_arn" {
  value = local.bootstrap ? null : aws_ecs_cluster.this[0].arn
}

output "workers_publisher_role_arn" {
  value       = aws_iam_role.workers_task.arn
  description = "Pass this role ARN into Account B evidence-queue module"
}

output "rds_endpoint" {
  value = local.bootstrap ? null : module.control_plane_db[0].endpoint
}

output "ops_alerts_sns_topic_arn" {
  value = local.bootstrap ? null : module.observability[0].sns_topic_arn
}

variable "profile" {
  type    = string
  default = "pilot"
  validation {
    condition     = contains(["pilot", "d5"], var.profile)
    error_message = "Select pilot or d5."
  }
}
variable "account_id" {
  type = string
  validation {
    condition     = can(regex("^[0-9]{12}$", var.account_id))
    error_message = "Expected AWS account ID."
  }
}
variable "publisher_only" {
  type        = bool
  default     = false
  description = "Initial publisher IAM bootstrap before B creates the queue. Do not re-enable on running pilot state."
}
locals { bootstrap = var.profile == "d5" || var.publisher_only }
variable "ingress" {
  default = null

  type = object({ certificate_arn = string, hostname = string })
}

variable "observer" {
  default = null
  type    = object({ groups = string, tenant = string, edge = string, environment = string })
}
variable "pilot" {
  default = null

  type = object({
    client_cidrs     = list(string), external_https_cidrs = list(string), queue_key_arn = string,
    evidence_account = string, evidence_vpc = string, evidence_dns = string, evidence_zone = string
  })
  validation {
    condition     = local.bootstrap ? true : try(var.pilot.evidence_account != var.account_id && length(var.pilot.external_https_cidrs) > 0 && alltrue([for c in var.pilot.external_https_cidrs : tonumber(split("/", c)[1]) >= 16]), false)
    error_message = "Use a different evidence account and explicit HTTPS destinations."
  }
}
module "https" {
  count       = local.bootstrap ? 0 : 1
  source      = "../../modules/https"
  evidence    = false
  vpc_id      = module.networking[0].vpc_id
  cidr        = module.networking[0].vpc_cidr
  subnets     = module.networking[0].private_app_subnet_ids
  certificate = var.ingress.certificate_arn
  hostname    = var.ingress.hostname
  zone        = aws_route53_zone.console[0].zone_id
  sources     = var.pilot.client_cidrs
}
resource "aws_eip" "nat" {
  count  = local.bootstrap ? 0 : 1
  domain = "vpc"
}
resource "aws_nat_gateway" "outbound" {
  count         = local.bootstrap ? 0 : 1
  allocation_id = aws_eip.nat[0].id
  subnet_id     = module.networking[0].public_subnet_ids[0]
}
resource "aws_route" "approved_https" {
  count                  = local.bootstrap ? 0 : 1
  route_table_id         = module.networking[0].private_route_table
  destination_cidr_block = "0.0.0.0/0"
  nat_gateway_id         = aws_nat_gateway.outbound[0].id
}
resource "aws_vpc_peering_connection" "evidence" {
  count         = local.bootstrap ? 0 : 1
  vpc_id        = module.networking[0].vpc_id
  peer_owner_id = var.pilot.evidence_account
  peer_vpc_id   = var.pilot.evidence_vpc
  auto_accept   = false
}
resource "aws_route" "evidence" {
  count                     = local.bootstrap ? 0 : 1
  route_table_id            = module.networking[0].private_route_table
  destination_cidr_block    = "10.50.0.0/16"
  vpc_peering_connection_id = aws_vpc_peering_connection.evidence[0].id
}
output "peering_request" { value = one(aws_vpc_peering_connection.evidence[*].id) }
resource "aws_route53_zone" "checkpoint" {
  count = local.bootstrap ? 0 : 1
  name  = trimprefix(var.checkpoint_service_url, "https://")
  vpc { vpc_id = module.networking[0].vpc_id }
}
resource "aws_route53_record" "checkpoint" {
  count   = local.bootstrap ? 0 : 1
  zone_id = aws_route53_zone.checkpoint[0].zone_id
  name    = aws_route53_zone.checkpoint[0].name
  type    = "A"
  alias {
    name                   = var.pilot.evidence_dns
    zone_id                = var.pilot.evidence_zone
    evaluate_target_health = true
  }
}
resource "terraform_data" "inputs" {
  lifecycle {
    precondition {
      condition     = local.bootstrap || alltrue([var.api_image_uri != null, var.workers_image_uri != null, var.web_image_uri != null, var.checkpoint_service_url != null, var.account_b_sqs_queue_arn != null, var.oidc_issuer != null, var.oidc_client_id != null, var.oidc_redirect_uri != null, var.email_relay_url != null, var.email_from != null, var.secret_arns != null, var.ingress != null, var.observer != null, var.pilot != null])
      error_message = "Pilot requires all runtime inputs."
    }
  }
}
resource "aws_route53_zone" "console" {
  count = local.bootstrap ? 0 : 1
  name  = var.ingress.hostname
  vpc { vpc_id = module.networking[0].vpc_id }
}
output "api_sg" { value = one(module.api[*].security_group_id) }
output "private_subnets" { value = local.bootstrap ? null : module.networking[0].private_app_subnet_ids }
variable "start_services" {
  type        = bool
  default     = true
  description = "Keep tasks stopped until the CP database and peering are ready."
}
