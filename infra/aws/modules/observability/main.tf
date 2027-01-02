# =============================================================================
# Handrail AWS Module — Observability (CloudWatch Dashboard, SLO Alarms, SNS)
# =============================================================================

variable "name_prefix" {
  type = string
}

variable "rds_instance_identifier" {
  type = string
}

variable "sqs_dlq_name" {
  type    = string
  default = null
}

variable "workers_log_group_name" {
  type    = string
  default = null
}

variable "checkpoint_log_group_name" {
  type    = string
  default = null
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_region" "current" {}

resource "aws_kms_key" "sns" {
  description             = "${var.name_prefix} SNS operational alerts KMS key"
  deletion_window_in_days = 30
  enable_key_rotation     = true
  tags                    = var.tags
}

resource "aws_sns_topic" "alerts" {
  name              = "${var.name_prefix}-ops-alerts"
  kms_master_key_id = aws_kms_key.sns.id
  tags              = var.tags
}

resource "aws_cloudwatch_metric_alarm" "rds_cpu_high" {
  alarm_name          = "${var.name_prefix}-rds-cpu-high"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 3
  metric_name         = "CPUUtilization"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 80
  alarm_description   = "RDS PostgreSQL CPU above 80% for 15 minutes"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
  dimensions          = { DBInstanceIdentifier = var.rds_instance_identifier }
  tags                = var.tags
}

resource "aws_cloudwatch_metric_alarm" "rds_storage_low" {
  alarm_name          = "${var.name_prefix}-rds-free-storage-low"
  comparison_operator = "LessThanThreshold"
  evaluation_periods  = 2
  metric_name         = "FreeStorageSpace"
  namespace           = "AWS/RDS"
  period              = 300
  statistic           = "Average"
  threshold           = 10737418240
  alarm_description   = "RDS PostgreSQL free storage below 10 GiB"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions          = { DBInstanceIdentifier = var.rds_instance_identifier }
  tags                = var.tags
}

resource "aws_cloudwatch_metric_alarm" "sqs_dlq_non_empty" {
  count               = var.sqs_dlq_name != null ? 1 : 0
  alarm_name          = "${var.name_prefix}-checkpoint-dlq-messages"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "ApproximateNumberOfMessagesVisible"
  namespace           = "AWS/SQS"
  period              = 60
  statistic           = "Maximum"
  threshold           = 0
  alarm_description   = "Checkpoint ingestion DLQ contains undelivered opaque leaf commitments"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  dimensions          = { QueueName = var.sqs_dlq_name }
  tags                = var.tags
}

resource "aws_cloudwatch_log_metric_filter" "evidence_tamper" {
  count          = var.workers_log_group_name != null ? 1 : 0
  name           = "${var.name_prefix}-evidence-tamper-filter"
  pattern        = "{ $.event = \"evidence_chain_tamper_detected\" }"
  log_group_name = var.workers_log_group_name

  metric_transformation {
    name      = "EvidenceChainTamperDetected"
    namespace = "Handrail/Security"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "evidence_tamper_alarm" {
  count               = var.workers_log_group_name != null ? 1 : 0
  alarm_name          = "${var.name_prefix}-CRITICAL-evidence-tamper"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "EvidenceChainTamperDetected"
  namespace           = "Handrail/Security"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_description   = "CRITICAL: Background workers detected an invalid audit hash chain"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  tags                = var.tags
}

resource "aws_cloudwatch_log_metric_filter" "worker_tick_errors" {
  count          = var.workers_log_group_name != null ? 1 : 0
  name           = "${var.name_prefix}-worker-tick-error-filter"
  pattern        = "{ $.event = \"worker_tick_error\" }"
  log_group_name = var.workers_log_group_name

  metric_transformation {
    name      = "WorkerTickErrors"
    namespace = "Handrail/Operations"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "worker_tick_errors_alarm" {
  count               = var.workers_log_group_name != null ? 1 : 0
  alarm_name          = "${var.name_prefix}-worker-tick-errors"
  comparison_operator = "GreaterThanOrEqualToThreshold"
  evaluation_periods  = 2
  metric_name         = "WorkerTickErrors"
  namespace           = "Handrail/Operations"
  period              = 300
  statistic           = "Sum"
  threshold           = 3
  treat_missing_data  = "notBreaching"
  alarm_description   = "Control Plane background workers experienced repeated tick failures (sweeper/coordinator/reconciler)"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  ok_actions          = [aws_sns_topic.alerts.arn]
  tags                = var.tags
}

resource "aws_cloudwatch_log_metric_filter" "checkpoint_fork_detected" {
  count          = var.checkpoint_log_group_name != null ? 1 : 0
  name           = "${var.name_prefix}-checkpoint-fork-detected-filter"
  pattern        = "{ $.event = \"checkpoint_fork_detected\" }"
  log_group_name = var.checkpoint_log_group_name

  metric_transformation {
    name      = "CheckpointForkDetected"
    namespace = "Handrail/Security"
    value     = "1"
  }
}

resource "aws_cloudwatch_metric_alarm" "checkpoint_fork_detected_alarm" {
  count               = var.checkpoint_log_group_name != null ? 1 : 0
  alarm_name          = "${var.name_prefix}-P0-CRITICAL-checkpoint-fork-detected"
  comparison_operator = "GreaterThanThreshold"
  evaluation_periods  = 1
  metric_name         = "CheckpointForkDetected"
  namespace           = "Handrail/Security"
  period              = 60
  statistic           = "Sum"
  threshold           = 0
  treat_missing_data  = "notBreaching"
  alarm_description   = "P0 CRITICAL: Account B Checkpoint Service detected a Merkle fork, rollback, or corrupted STH and froze the log (WP-R4)"
  alarm_actions       = [aws_sns_topic.alerts.arn]
  tags                = var.tags
}

resource "aws_cloudwatch_dashboard" "this" {
  dashboard_name = "${var.name_prefix}-slo-dashboard"
  dashboard_body = jsonencode({
    widgets = [
      {
        type   = "metric"
        x      = 0
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "RDS PostgreSQL CPU & Connections"
          region = data.aws_region.current.name
          metrics = [
            ["AWS/RDS", "CPUUtilization", "DBInstanceIdentifier", var.rds_instance_identifier],
            ["AWS/RDS", "DatabaseConnections", "DBInstanceIdentifier", var.rds_instance_identifier]
          ]
          period = 60
          stat   = "Average"
        }
      },
      {
        type   = "metric"
        x      = 12
        y      = 0
        width  = 12
        height = 6
        properties = {
          title  = "RDS Free Storage Space (Bytes)"
          region = data.aws_region.current.name
          metrics = [
            ["AWS/RDS", "FreeStorageSpace", "DBInstanceIdentifier", var.rds_instance_identifier]
          ]
          period = 300
          stat   = "Minimum"
        }
      }
    ]
  })
}

output "sns_topic_arn" {
  value = aws_sns_topic.alerts.arn
}

output "dashboard_name" {
  value = aws_cloudwatch_dashboard.this.dashboard_name
}
