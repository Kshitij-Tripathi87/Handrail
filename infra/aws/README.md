# Handrail AWS environments

## Offline verification

Use Terraform 1.12.2 with the checked-in AWS provider lockfiles. Run from the repository root in a clean checkout with no cloud credentials. The GitHub workflow does this for both roots. Every test uses a mocked AWS provider and only plans. These checks cannot verify regional service availability, actual IAM decisions, DNS, certificates, network access, billing, or the D5 result.

```bash
terraform fmt -check -recursive infra/aws
for root in infra/aws/environments/account-*; do
  terraform -chdir="$root" init -backend=false -input=false -lockfile=readonly
  terraform -chdir="$root" validate
  terraform -chdir="$root" test
done
node --test scripts/d5/proofs.test.mjs
node scripts/d5/qualify-aws-evidence.mjs --dry-run
```

## Profiles and cost controls

| Profile | Account A | Account B |
|---|---|---|
| d5 | Publisher identity only. No VPC, database, NAT or services. | One task per service, two single-AZ db.t4g.small PostgreSQL 16 instances at 20 GB each, eight interface endpoints using one subnet, one internal ALB. No peering. |
| pilot | Control plane, workers, web, internal ALB, one outbound NAT, Multi-AZ database. | Two tasks per service, Multi-AZ databases, two endpoint subnets, internal ALB, peering for checkpoint HTTPS. No D5 role or control bucket. |

Use separate versioned, encrypted, private state buckets per account and separate keys per profile. Supply bucket, key, region and expected backend account IDs at initialization. Both backends opt into native S3 locking. Use a fresh checkout for stateful work. Never repurpose pilot state for d5 or reset publisher_only on a running pilot. Review existing state addresses before migrating prior deployments. Account A now has counted resources.

## Future staging sequence, subject to authorization

1. Prepare the account identities, private runner access, state, existing operator and security-admin roles, regional ACM certificates trusted by clients, five B Secrets Manager entries and a digest-pinned private ECR checkpoint image. Use dedicated synthetic staging keys and accounts. The examples in each root are templates. Replace every placeholder, account ID and ARN. Keep values out of Git and Terraform. Execution roles assume Secrets Manager default encryption. Confirm the selected PG16 release, class, AZs and Ed25519 key type in Mumbai before spending.
2. Use the same profile and environment_name in both roots. For D5 use the A example unchanged except for identity. For pilot start A with publisher_only=true. Pass workers_publisher_role_arn into B. The new role must exist before B creates its resource policies.
3. Prepare B with start_services=false. The root creates a private hosted zone at ingress.hostname and terminates TLS at the internal ALB. The ALB uses HTTP within restricted target groups. The certificate must cover that hostname. Provide a VPC-local migration task using the corresponding service security group and privileged database credentials. Run pnpm run db:migrate --target=checkpoint from the built repository. Witness initializes its separate schema on startup. Supply runtime DB URLs using verified TLS, separate credentials and the RDS CA. Pin the checkpoint public descriptor in the witness trusted keys JSON array, including the KMS key ID as kid, publicKeyPem, purpose evidence_checkpoint and status active. Enable tasks only after bootstrap and check both target groups.
4. D5 uses a private, separately managed runner inside B with Node 24, the built workspace and AWS CLI v2. The normal checkpoint image is not the runner. Permit HTTPS to the internal ALB, regional interface endpoints and S3 prefix list. Have the approved operator assume qualifier_role. Export temporary session credentials into that process only. The custom Node provider does not read SSO profiles. Use regional STS. Set HANDRAIL_D5_PRINCIPAL_ARN to the exact session ARN. See the dry run for inputs. Map witness_id to HANDRAIL_WITNESS_ID, witness_kms_key_arn to WITNESS_KMS_KEY_ID, evidence_url to HANDRAIL_WITNESS_URL and control_bucket to HANDRAIL_D5_CONTROL_BUCKET. Pass witness authentication through Secrets Manager. Never give the qualifier access to live signing keys.
5. The qualifier checks retained versions, a paired control, delivered CloudTrail records and a signed co-located Witness receipt. A live run leaves locked objects, including two archive versions for at least 90 days. Archive deletes remain policy-denied. The control bucket must have no default retention. Live success still exits 2 with NOT_QUALIFIED pending independent governance review. Do not enable G7.
6. Only for a separate pilot, supply A runtime inputs (see profiles.tftest.hcl), B outputs evidence_vpc, evidence_dns, evidence_zone, queue_key_arn, sqs_queue_arn and evidence_url. Use the web build argument HANDRAIL_ALB=true to remove Compose-only upstreams. Set publisher_only=false and start_services=false. Review the A peering request before passing its ID to B. Confirm private DNS, routes and TLS. Migrate the CP with pnpm run db:migrate --target=control-plane and enable services. The console requires private connectivity, DNS resolution and approved client CIDRs. Provide private access separately. The single NAT is an outbound availability dependency. Supply stable narrow destination CIDRs for OIDC and relay HTTPS. The HTTP checkpoint publisher uses private peering, while SQS policy alone does not test application delivery.

## Limits

Budget for retained objects, keys, load balancers, NAT, endpoint hours, logs, snapshots and databases even if ECS desired counts are zero. No stop or destruction is scheduled. RDS and ALB deletion protection and archive prevent_destroy remain enabled. Access-log delivery alone uses SSE-S3 per AWS requirements. Evidence and CloudTrail objects use SSE-KMS. D5 uses an Account B co-located Witness. Independent administration, PITR, alarm delivery and partner G6 require separate evidence.
