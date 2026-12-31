# =============================================================================
# Handrail AWS Module — Cross-Account SQS FIFO Evidence Ingestion Queue + DLQ
# =============================================================================

variable "name_prefix" {
  type = string
}

variable "account_a_publisher_role_arn" {
  type        = string
  description = "Account A Workers IAM role ARN authorized ONLY for sqs:SendMessage"
}

variable "checkpoint_service_role_arn" {
  type        = string
  description = "Account B Checkpoint Service IAM role ARN authorized for Receive/Delete"
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_caller_identity" "current" {}

resource "aws_kms_key" "sqs" {
  description             = "${var.name_prefix} SQS FIFO evidence ingestion KMS key"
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
        Sid       = "AllowAccountAPublisherEncrypt"
        Effect    = "Allow"
        Principal = { AWS = var.account_a_publisher_role_arn }
        Action    = ["kms:GenerateDataKey", "kms:Decrypt"]
        Resource  = "*"
      },
      {
        Sid       = "AllowAccountBConsumerDecrypt"
        Effect    = "Allow"
        Principal = { AWS = var.checkpoint_service_role_arn }
        Action    = ["kms:Decrypt", "kms:GenerateDataKey"]
        Resource  = "*"
      }
    ]
  })

  tags = var.tags
}

resource "aws_sqs_queue" "dlq" {
  name                      = "${var.name_prefix}-checkpoints-dlq.fifo"
  fifo_queue                = true
  kms_master_key_id         = aws_kms_key.sqs.arn
  message_retention_seconds = 1209600
  tags                      = var.tags
}

resource "aws_sqs_queue" "main" {
  name                        = "${var.name_prefix}-checkpoints.fifo"
  fifo_queue                  = true
  content_based_deduplication = false
  kms_master_key_id           = aws_kms_key.sqs.arn
  visibility_timeout_seconds  = 60
  message_retention_seconds   = 1209600
  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.dlq.arn
    maxReceiveCount     = 5
  })
  tags = var.tags
}

resource "aws_sqs_queue_policy" "main" {
  queue_url = aws_sqs_queue.main.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Sid       = "DenyInsecureTransport"
        Effect    = "Deny"
        Principal = "*"
        Action    = "sqs:*"
        Resource  = aws_sqs_queue.main.arn
        Condition = { Bool = { "aws:SecureTransport" = "false" } }
      },
      {
        Sid       = "AllowAccountASendOpaqueLeafOnly"
        Effect    = "Allow"
        Principal = { AWS = var.account_a_publisher_role_arn }
        Action    = ["sqs:SendMessage"]
        Resource  = aws_sqs_queue.main.arn
      },
      {
        Sid       = "AllowAccountBCheckpointServiceConsume"
        Effect    = "Allow"
        Principal = { AWS = var.checkpoint_service_role_arn }
        Action    = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"]
        Resource  = aws_sqs_queue.main.arn
      }
    ]
  })
}

output "queue_url" {
  value = aws_sqs_queue.main.url
}

output "queue_arn" {
  value = aws_sqs_queue.main.arn
}

output "dlq_name" {
  value = aws_sqs_queue.dlq.name
}

output "dlq_arn" {
  value = aws_sqs_queue.dlq.arn
}
output "key_arn" { value = aws_kms_key.sqs.arn }
