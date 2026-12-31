variable "vpc_id" { type = string }
variable "subnets" { type = list(string) }
variable "certificate" { type = string }
variable "hostname" { type = string }
variable "zone" { type = string }
variable "sources" {
  type = list(string)
  validation {
    condition     = length(var.sources) > 0 && alltrue([for c in var.sources : can(cidrnetmask(c)) && try(tonumber(split("/", c)[1]) >= 16, false)])
    error_message = "Supply explicit IPv4 networks /16 or narrower."
  }
}
variable "internal" { type = bool }
variable "cidr" { type = string }
locals {
  ports = var.internal ? tomap({ checkpoint = 3002, witness = 3003 }) : tomap({ api = 3000, web = 8080 })
}
resource "aws_security_group" "lb" {
  vpc_id      = var.vpc_id
  description = "Restricted Handrail TLS ingress"
  ingress {
    description = "Approved HTTPS sources"
    protocol    = "tcp"
    from_port   = 443
    to_port     = 443
    cidr_blocks = var.sources
  }
  dynamic "egress" {
    for_each = local.ports
    content {
      description = "Target and health checks"
      protocol    = "tcp"
      from_port   = egress.value
      to_port     = egress.value
      cidr_blocks = [var.cidr]
    }
  }
}
resource "aws_lb" "this" {
  internal                   = var.internal
  load_balancer_type         = "application"
  subnets                    = var.subnets
  security_groups            = [aws_security_group.lb.id]
  drop_invalid_header_fields = true
  enable_deletion_protection = true
}
resource "aws_lb_target_group" "service" {
  for_each    = local.ports
  vpc_id      = var.vpc_id
  target_type = "ip"
  protocol    = "HTTP"
  port        = each.value
  health_check {
    path    = var.internal ? "/healthz" : (each.key == "web" ? "/index.html" : "/health")
    matcher = "200"
  }
}
resource "aws_lb_listener" "tls" {
  load_balancer_arn = aws_lb.this.arn
  port              = 443
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = var.certificate
  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.service[var.internal ? "checkpoint" : "web"].arn
  }
}
resource "aws_lb_listener_rule" "service" {
  listener_arn = aws_lb_listener.tls.arn
  priority     = 10
  action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.service[var.internal ? "witness" : "api"].arn
  }
  condition {
    path_pattern { values = var.internal ? ["/v1/witness/*"] : ["/v1/*", "/auth/*", "/edge/*", "/health"] }
  }
  dynamic "condition" {
    for_each = var.internal ? [1] : []
    content {
      source_ip { values = [var.cidr] }
    }
  }
}
resource "aws_route53_record" "alias" {
  zone_id = var.zone
  name    = var.hostname
  type    = "A"
  alias {
    name                   = aws_lb.this.dns_name
    zone_id                = aws_lb.this.zone_id
    evaluate_target_health = true
  }
}
output "targets" {
  value      = { for k, t in aws_lb_target_group.service : k => t.arn }
  depends_on = [aws_lb_listener_rule.service]
}
output "sg" { value = aws_security_group.lb.id }
output "dns" { value = aws_lb.this.dns_name }
output "zone" { value = aws_lb.this.zone_id }
