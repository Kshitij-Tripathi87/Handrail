# =============================================================================
# Handrail AWS Module — Hardened Private ECS Fargate Service
# =============================================================================

variable "name_prefix" {
  type = string
}

variable "service_name" {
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

variable "subnet_ids" {
  type = list(string)
}

variable "s3_prefix" { type = string }
variable "https_destinations" {
  type    = list(string)
  default = []
}
variable "image_uri" {
  validation {
    condition     = can(regex("@sha256:[a-f0-9]{64}$", var.image_uri))
    error_message = "Expected a digest-pinned image."
  }
  type        = string
  description = "Digest-pinned ECR image URI (repo@sha256:...)"
}

variable "container_port" {
  type = number
}

variable "command" {
  type    = list(string)
  default = null
}

variable "cpu" {
  type    = number
  default = 512
}

variable "memory" {
  type    = number
  default = 1024
}

variable "desired_count" {
  type    = number
  default = 2
}

variable "environment" {
  type    = map(string)
  default = {}
}

variable "secrets" {
  type        = map(string)
  default     = {}
  description = "Map of env var name -> AWS Secrets Manager ARN (no plaintext secrets)"
}

variable "task_role_arn" {
  type = string
}

variable "execution_role_arn" {
  type = string
}

variable "ingress_security_group_ids" {
  type    = list(string)
  default = []
}

variable "target_group_arn" {
  type    = string
  default = null
}

variable "log_kms_key_arn" {
  type = string
}

variable "tags" {
  type    = map(string)
  default = {}
}

data "aws_region" "current" {}

resource "aws_cloudwatch_log_group" "this" {
  name              = "/ecs/${var.name_prefix}/${var.service_name}"
  retention_in_days = 365
  kms_key_id        = var.log_kms_key_arn
  tags              = var.tags
}

resource "aws_security_group" "this" {
  name        = "${var.name_prefix}-${var.service_name}-sg"
  description = "Least-privilege security group for ECS service ${var.service_name}"
  vpc_id      = var.vpc_id

  dynamic "ingress" {
    for_each = length(var.ingress_security_group_ids) > 0 ? [1] : []
    content {
      description     = "Service port from authorized upstream security groups"
      from_port       = var.container_port
      to_port         = var.container_port
      protocol        = "tcp"
      security_groups = var.ingress_security_group_ids
    }
  }

  egress {
    description = "Internal VPC traffic (RDS, VPC endpoints, service mesh)"
    from_port   = 443
    to_port     = 5432
    protocol    = "tcp"
    cidr_blocks = [var.vpc_cidr]
  }

  egress {
    description     = "S3 gateway endpoint including private ECR layers"
    protocol        = "tcp"
    from_port       = 443
    to_port         = 443
    prefix_list_ids = [var.s3_prefix]
  }
  dynamic "egress" {
    for_each = length(var.https_destinations) > 0 ? [1] : []
    content {
      description = "Approved outbound HTTPS destinations"
      protocol    = "tcp"
      from_port   = 443
      to_port     = 443
      cidr_blocks = var.https_destinations
    }
  }
  tags = var.tags
}

locals {
  container_def = merge(
    {
      name                   = var.service_name
      image                  = var.image_uri
      essential              = true
      readonlyRootFilesystem = true
      user                   = var.service_name == "control-plane-web" ? "101:101" : "1000:1000"
      portMappings = [{
        containerPort = var.container_port
        hostPort      = var.container_port
        protocol      = "tcp"
      }]
      linuxParameters = {
        initProcessEnabled = true
        capabilities = {
          drop = ["ALL"]
        }
      }
      environment = [
        for k, v in var.environment : { name = k, value = v }
      ]
      secrets = [
        for k, arn in var.secrets : { name = k, valueFrom = arn }
      ]
      mountPoints = [{
        sourceVolume  = "tmp"
        containerPath = "/tmp"
        readOnly      = false
      }]
      logConfiguration = {
        logDriver = "awslogs"
        options = {
          awslogs-group         = aws_cloudwatch_log_group.this.name
          awslogs-region        = data.aws_region.current.region
          awslogs-stream-prefix = var.service_name
        }
      }
    },
    var.command != null ? { command = var.command } : {}
  )
}

resource "aws_ecs_task_definition" "this" {
  family                   = "${var.name_prefix}-${var.service_name}"
  network_mode             = "awsvpc"
  requires_compatibilities = ["FARGATE"]
  cpu                      = tostring(var.cpu)
  memory                   = tostring(var.memory)
  execution_role_arn       = var.execution_role_arn
  task_role_arn            = var.task_role_arn

  volume {
    name = "tmp"
  }

  container_definitions = jsonencode([local.container_def])
  tags                  = var.tags
}

resource "aws_ecs_service" "this" {
  name                               = "${var.name_prefix}-${var.service_name}"
  cluster                            = var.cluster_arn
  task_definition                    = aws_ecs_task_definition.this.arn
  desired_count                      = var.desired_count
  launch_type                        = "FARGATE"
  enable_execute_command             = false
  deployment_minimum_healthy_percent = 50
  deployment_maximum_percent         = 200

  deployment_circuit_breaker {
    enable   = true
    rollback = true
  }

  network_configuration {
    subnets          = var.subnet_ids
    security_groups  = [aws_security_group.this.id]
    assign_public_ip = false
  }

  dynamic "load_balancer" {
    for_each = var.target_group_arn != null ? [var.target_group_arn] : []
    content {
      target_group_arn = load_balancer.value
      container_name   = var.service_name
      container_port   = var.container_port
    }
  }

  tags = var.tags
}

output "security_group_id" {
  value = aws_security_group.this.id
}

output "service_name" {
  value = aws_ecs_service.this.name
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.this.name
}

output "replicas" { value = aws_ecs_service.this.desired_count }
