mock_provider "aws" {
  mock_data "aws_caller_identity" {
    defaults = { account_id = "111111111111" }
  }
  mock_data "aws_region" {
    defaults = { region = "ap-south-1" }
  }
}
variables {
  account_id  = "111111111111"
  ingress     = { hostname = "service.example.org", certificate_arn = "arn:aws:acm:ap-south-1:111111111111:certificate/00000000-0000-0000-0000-000000000000" }
  secret_arns = { database_url = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:database_url-abcdef", cookie_secret = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:cookie_secret-abcdef", csrf_secret = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:csrf_secret-abcdef", signing_private_key = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:signing_private_key-abcdef", signing_public_key = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:signing_public_key-abcdef", notification_key_hex = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:notification_key_hex-abcdef", checkpoint_service_token = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:checkpoint_service_token-abcdef", edge_token = "arn:aws:secretsmanager:ap-south-1:111111111111:secret:edge_token-abcdef" }

  api_image_uri           = "111111111111.dkr.ecr.ap-south-1.amazonaws.com/test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  workers_image_uri       = "111111111111.dkr.ecr.ap-south-1.amazonaws.com/test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  web_image_uri           = "111111111111.dkr.ecr.ap-south-1.amazonaws.com/test@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  oidc_issuer             = "https://auth.example.org"
  oidc_client_id          = "handrail"
  oidc_redirect_uri       = "https://service.example.org/auth"
  email_relay_url         = "https://relay.example.org"
  email_from              = "test@example.org"
  checkpoint_service_url  = "https://checkpoint.example.org"
  account_b_sqs_queue_arn = "arn:aws:sqs:ap-south-1:222222222222:q.fifo"
  observer                = { edge = "e", tenant = "t", environment = "shadow", groups = "audit" }
  pilot                   = { client_cidrs = ["192.0.2.1/32"], external_https_cidrs = ["192.0.2.2/32"], queue_key_arn = "arn:aws:kms:ap-south-1:222222222222:key/1234", evidence_account = "222222222222", evidence_vpc = "vpc-0123456789abcdef0", evidence_dns = "internal.example.org", evidence_zone = "Z123456" }
}
run "d5" {
  command = plan
  variables {
    profile          = "d5"
    environment_name = "d5"
    pilot            = null
    ingress          = null
    secret_arns      = null
  }
  assert {
    condition     = length(module.networking) == 0 && length(module.control_plane_db) == 0 && length(module.api) == 0 && length(aws_nat_gateway.outbound) == 0
    error_message = "D5 should only bootstrap publisher identity."
  }
}
run "pilot" {
  command = plan
  assert {
    condition     = length(module.api) == 1 && length(module.https) == 1
    error_message = "Pilot runtime missing"
  }
}

run "initial_publisher" {
  command = plan
  variables {
    publisher_only = true
    pilot          = null
  }
  assert {
    condition     = length(module.networking) == 0 && length(module.api) == 0
    error_message = "Publisher bootstrap must not create the runtime."
  }
}
