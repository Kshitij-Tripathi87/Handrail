mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "222222222222" }
  }
  mock_data "aws_region" {
    defaults = { region = "ap-south-1" }
  }
}
variables {
  account_id  = "222222222222"
  ingress     = { hostname = "service.example.org", certificate_arn = "arn:aws:acm:ap-south-1:222222222222:certificate/00000000-0000-0000-0000-000000000000" }
  secret_arns = { checkpoint_database_url = "arn:aws:secretsmanager:ap-south-1:222222222222:secret:checkpoint_database_url-abcdef", checkpoint_auth_token = "arn:aws:secretsmanager:ap-south-1:222222222222:secret:checkpoint_auth_token-abcdef", witness_database_url = "arn:aws:secretsmanager:ap-south-1:222222222222:secret:witness_database_url-abcdef", witness_auth_token = "arn:aws:secretsmanager:ap-south-1:222222222222:secret:witness_auth_token-abcdef", witness_trusted_log_keys = "arn:aws:secretsmanager:ap-south-1:222222222222:secret:witness_trusted_log_keys-abcdef" }

  checkpoint_service_image_uri = "222222222222.dkr.ecr.ap-south-1.amazonaws.com/test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  security_admin_role_arn      = "arn:aws:iam::222222222222:role/admin"
  account_a_publisher_role_arn = "arn:aws:iam::111111111111:role/publisher"
  archive_bucket_name          = "example-archive-mock"
}
run "d5" {
  command = plan
  variables {
    profile                = "d5"
    environment_name       = "d5"
    qualification_operator = "arn:aws:iam::222222222222:role/operator"
  }
  assert {
    condition     = length(aws_s3_bucket.control) == 1 && length(aws_iam_role.qualifier) == 1 && module.checkpoint_db.multi_az == false && module.checkpoint_ecs.replicas == 1 && module.witness.replicas == 1 && !module.witness.multi_az && module.networking.endpoint_count == 8
    error_message = "D5 isolation or reduced sizing failed"
  }
}
run "pilot" {
  command = plan
  assert {
    condition     = length(aws_s3_bucket.control) == 0 && length(aws_iam_role.qualifier) == 0 && module.checkpoint_db.multi_az && module.checkpoint_ecs.replicas == 2 && module.witness.multi_az && module.witness.replicas == 2 && module.networking.endpoint_count == 12
    error_message = "Pilot isolation or sizing failed"
  }
}
run "reject_same_account" {
  command = plan
  variables { account_a_publisher_role_arn = "arn:aws:iam::222222222222:role/publisher" }
  expect_failures = [var.account_a_publisher_role_arn]
}
run "reject_false_independence" {
  command = plan
  variables { witness_trust_domain = "independent_external" }
  expect_failures = [var.witness_trust_domain]
}

run "reject_short_retention" {
  command = plan
  variables { retention_days = 89 }
  expect_failures = [var.retention_days]
}
run "foundation" {
  command = plan
  variables { start_services = false }
  assert {
    condition     = module.checkpoint_ecs.replicas == 0 && module.witness.replicas == 0
    error_message = "Do not start services before database bootstrap."
  }
}
