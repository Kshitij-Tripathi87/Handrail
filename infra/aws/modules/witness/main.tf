# =============================================================================
# Handrail AWS Module — Independent Witness (Separate KMS Key + DB + IAM)
# =============================================================================
# Designed to deploy either in an independent third AWS account/external host
# or in an isolated trust boundary with strictly distinct KMS key, RDS instance,
# and IAM role from the Checkpoint Service.
# =============================================================================

variable "name_prefix" {
  type = string
}

variable "cluster_arn" {
  type = string
}

variable "vpc_id" {
  type = string
}

variable "vpc_cidr" {
  type = string
}

variable "app_subnet_ids" {
  type = list(string)
}

variable "data_subnet_ids" {
  type = list(string)
}

variable "image_uri" {
  type = string
}

variable "start_services" { type = bool }
variable "d5" { type = bool }
variable "s3_prefix" { type = string }
variable "target" { type = string }
variable "listener_sg_id" {
  type = string
}

variable "witness_auth_token_secret_arn" {
  type = string
}

variable "witness_database_url_secret_arn" {
  type = string
}

variable "witness_trusted_log_keys_secret_arn" {
  type = string
}

variable "witness_trust_domain" {
  type    = string
  default = "account_b_co_located"
}

variable "security_admin_role_arn" {
  type = string
}

variable "log_kms_key_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_caller_identity" "current" {}

resource "aws_iam_role" "witness_task" {
  name = "${var.name_prefix}-witness-task-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

resource "aws_iam_role" "witness_execution" {
  name = "${var.name_prefix}-witness-exec-role"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Principal = { Service = "ecs-tasks.amazonaws.com" }
      Action    = "sts:AssumeRole"
    }]
  })
  tags = var.tags
}

resource "aws_iam_role_policy_attachment" "witness_exec_managed" {
  role       = aws_iam_role.witness_execution.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AmazonECSTaskExecutionRolePolicy"
}

resource "aws_iam_role_policy" "witness_exec_secrets" {
  name = "${var.name_prefix}-witness-exec-secrets"
  role = aws_iam_role.witness_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["secretsmanager:GetSecretValue"]
      Resource = [
        var.witness_auth_token_secret_arn,
        var.witness_database_url_secret_arn,
        var.witness_trusted_log_keys_secret_arn
      ]
    }]
  })
}

# trivy:ignore:AVD-AWS-0065 AWS KMS does not support automatic rotation on asymmetric ECC_NIST_EDWARDS25519 keys; rotation follows ADR-015 staged key lifecycle.
resource "aws_kms_key" "witness_signing" {
  description              = "${var.name_prefix} Independent Witness Ed25519 signing key"
  customer_master_key_spec = "ECC_NIST_EDWARDS25519"
  key_usage                = "SIGN_VERIFY"
  deletion_window_in_days  = 30

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "WitnessAdminOnly"
        Effect    = "Allow"
        Principal = { AWS = [var.security_admin_role_arn, "arn:aws:iam::${data.aws_caller_identity.current.account_id}:root"] }
        Action    = "kms:*"
        Resource  = "*"
      },
      {
        Sid       = "WitnessTaskSignOnly"
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.witness_task.arn }
        Action    = ["kms:GetPublicKey", "kms:DescribeKey"]
        Resource  = "*"
      },
      {
        Effect    = "Allow"
        Principal = { AWS = aws_iam_role.witness_task.arn }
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
    HandrailKeyPurpose = "independent_witness"
  })
}

module "witness_ecs" {
  source = "../ecs-service"

  name_prefix                = var.name_prefix
  service_name               = "witness"
  cluster_arn                = var.cluster_arn
  vpc_id                     = var.vpc_id
  vpc_cidr                   = var.vpc_cidr
  subnet_ids                 = var.app_subnet_ids
  image_uri                  = var.image_uri
  container_port             = 3003
  command                    = ["node", "dist/witness-main.js"]
  cpu                        = 256
  memory                     = 512
  desired_count              = var.start_services ? (var.d5 ? 1 : 2) : 0
  s3_prefix                  = var.s3_prefix
  target_group_arn           = var.target
  task_role_arn              = aws_iam_role.witness_task.arn
  execution_role_arn         = aws_iam_role.witness_execution.arn
  ingress_security_group_ids = [var.listener_sg_id]
  log_kms_key_arn            = var.log_kms_key_arn

  environment = {
    NODE_ENV                      = "production"
    PORT                          = "3003"
    HANDRAIL_WITNESS_ID           = "${var.name_prefix}-witness-v1"
    HANDRAIL_WITNESS_TRUST_DOMAIN = var.witness_trust_domain
    WITNESS_KMS_KEY_ID            = aws_kms_key.witness_signing.arn
  }

  secrets = {
    WITNESS_DATABASE_URL          = var.witness_database_url_secret_arn
    HANDRAIL_WITNESS_AUTH_TOKEN   = var.witness_auth_token_secret_arn
    WITNESS_TRUSTED_LOG_KEYS_JSON = var.witness_trusted_log_keys_secret_arn
  }

  tags = var.tags
}

module "witness_db" {
  source = "../rds-postgres"

  name_prefix                = "${var.name_prefix}-witness"
  vpc_id                     = var.vpc_id
  subnet_ids                 = var.data_subnet_ids
  allowed_security_group_ids = [module.witness_ecs.security_group_id]
  db_name                    = "handrail_witness"
  instance_class             = "db.t4g.small"
  allocated_storage_gb       = 20
  max_allocated_storage_gb   = 100
  multi_az                   = !var.d5
  backup_retention_period    = 35
  tags                       = var.tags
}

output "witness_kms_key_arn" {
  value = aws_kms_key.witness_signing.arn
}

output "witness_db_endpoint" {
  value = module.witness_db.endpoint
}

output "witness_security_group_id" {
  value = module.witness_ecs.security_group_id
}

output "replicas" { value = module.witness_ecs.replicas }
output "multi_az" { value = module.witness_db.multi_az }
