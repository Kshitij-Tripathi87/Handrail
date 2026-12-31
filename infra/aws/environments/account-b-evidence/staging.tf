variable "qualification_operator" {
  type    = string
  default = null
  validation {
    condition     = var.profile != "d5" || try(startswith(var.qualification_operator, "arn:aws:iam::${var.account_id}:role/"), false)
    error_message = "Specify the pre-existing Account B qualification operator role."
  }
}
variable "peering_request" {
  type    = string
  default = null
  validation {
    condition     = var.profile != "d5" || var.peering_request == null
    error_message = "D5 must stay isolated."
  }
}
resource "aws_vpc_peering_connection_accepter" "pilot" {
  count                     = var.peering_request == null ? 0 : 1
  vpc_peering_connection_id = var.peering_request
  auto_accept               = true
  lifecycle {
    precondition {
      condition     = data.aws_vpc_peering_connection.request[0].owner_id == split(":", var.account_a_publisher_role_arn)[4] && data.aws_vpc_peering_connection.request[0].peer_vpc_id == module.networking.vpc_id && data.aws_vpc_peering_connection.request[0].cidr_block == "10.40.0.0/16"
      error_message = "Peering must originate in the approved control plane account and target this VPC."
    }
  }
}
data "aws_vpc_peering_connection" "request" {
  count = var.peering_request == null ? 0 : 1
  id    = var.peering_request
}
resource "aws_route" "pilot" {
  count                     = var.peering_request == null ? 0 : 1
  route_table_id            = module.networking.private_route_table
  destination_cidr_block    = "10.40.0.0/16"
  vpc_peering_connection_id = aws_vpc_peering_connection_accepter.pilot[0].id
}
resource "aws_route53_zone" "private" {
  name = var.ingress.hostname
  vpc { vpc_id = module.networking.vpc_id }
}
module "https" {
  source      = "../../modules/https"
  evidence    = true
  vpc_id      = module.networking.vpc_id
  cidr        = module.networking.vpc_cidr
  subnets     = module.networking.private_app_subnet_ids
  certificate = var.ingress.certificate_arn
  hostname    = var.ingress.hostname
  zone        = aws_route53_zone.private.zone_id
  sources     = local.d5 ? [module.networking.vpc_cidr] : [module.networking.vpc_cidr, "10.40.0.0/16"]
}
resource "aws_iam_role" "qualifier" {
  count = local.d5 ? 1 : 0
  name  = "${local.name_prefix}-qualifier"
  assume_role_policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { AWS = var.qualification_operator }, Action = "sts:AssumeRole" }]
  })
}
resource "aws_s3_bucket" "control" {
  count               = local.d5 ? 1 : 0
  bucket              = "${var.archive_bucket_name}-control"
  object_lock_enabled = true
  force_destroy       = false
}
resource "aws_s3_bucket_versioning" "control" {
  count  = local.d5 ? 1 : 0
  bucket = aws_s3_bucket.control[0].id
  versioning_configuration { status = "Enabled" }
}
resource "aws_s3_bucket_public_access_block" "control" {
  count                   = local.d5 ? 1 : 0
  bucket                  = aws_s3_bucket.control[0].id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_s3_bucket_server_side_encryption_configuration" "control" {
  count  = local.d5 ? 1 : 0
  bucket = aws_s3_bucket.control[0].id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = module.evidence_kms.archive_sse_key_arn
    }
  }
}
resource "aws_s3_bucket_policy" "control" {
  count  = local.d5 ? 1 : 0
  bucket = aws_s3_bucket.control[0].id
  policy = jsonencode({
    Version   = "2012-10-17"
    Statement = [{ Effect = "Deny", Principal = "*", Action = "s3:*", Resource = [aws_s3_bucket.control[0].arn, "${aws_s3_bucket.control[0].arn}/*"], Condition = { Bool = { "aws:SecureTransport" = "false" } } }]
  })
}
locals {
  audit        = "arn:aws:s3:::${var.archive_bucket_name}-cloudtrail"
  audit_prefix = "AWSLogs/${var.account_id}/CloudTrail/${var.aws_region}/"
}
resource "aws_iam_role_policy" "qualifier" {
  count = local.d5 ? 1 : 0
  role  = aws_iam_role.qualifier[0].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      { Effect = "Allow", Action = ["s3:GetBucketVersioning", "s3:GetBucketObjectLockConfiguration"], Resource = module.evidence_archive.archive_bucket_arn },
      { Effect = "Allow", Action = ["s3:PutObject", "s3:PutObjectRetention", "s3:GetObject", "s3:GetObjectVersion", "s3:GetObjectRetention", "s3:DeleteObjectVersion"],
      Resource = ["${module.evidence_archive.archive_bucket_arn}/checkpoints/d5-qual-*", "${aws_s3_bucket.control[0].arn}/d5-control/*"] },
      { Effect = "Allow", Action = ["cloudtrail:GetTrail", "cloudtrail:GetTrailStatus", "cloudtrail:GetEventSelectors"], Resource = module.evidence_archive.cloudtrail_arn },
      { Effect = "Allow", Action = ["s3:ListBucket"], Resource = local.audit, Condition = { StringLike = { "s3:prefix" = "${local.audit_prefix}*" } } },
      { Effect = "Allow", Action = ["s3:GetObject"], Resource = "${local.audit}/${local.audit_prefix}*" },
      { Effect = "Allow", Action = ["kms:Decrypt", "kms:GenerateDataKey"], Resource = module.evidence_kms.archive_sse_key_arn, Condition = { StringEquals = { "kms:ViaService" = "s3.${var.aws_region}.amazonaws.com" } } },
      { Effect = "Allow", Action = ["kms:GetPublicKey"], Resource = module.witness.witness_kms_key_arn },
      { Effect = "Allow", Action = ["secretsmanager:GetSecretValue"], Resource = var.secret_arns.witness_auth_token }
    ]
  })
}
output "evidence_vpc" { value = module.networking.vpc_id }
output "evidence_dns" { value = module.https.dns }
output "evidence_zone" { value = module.https.zone }
output "queue_key_arn" { value = module.evidence_queue.key_arn }
output "qualifier_role" { value = one(aws_iam_role.qualifier[*].arn) }
output "control_bucket" { value = one(aws_s3_bucket.control[*].bucket) }
output "private_subnets" { value = module.networking.private_app_subnet_ids }
output "evidence_url" { value = "https://${var.ingress.hostname}" }
