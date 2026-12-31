import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { setTimeout as sleep } from "node:timers/promises";

const sha = (body, format = "hex") => createHash("sha256").update(body).digest(format);
function requireProof(ok, reason) {
  if (!ok) throw new Error("D5 NOT_QUALIFIED: " + reason);
}

export function createProbe({ region, credentials, sign, account, kms, request = fetch }) {
  return async (bucket, key, method, version, body, until) => {
    requireProof(/^[a-z0-9-]{3,63}$/.test(bucket) && /^[a-z0-9-]+$/.test(region), "invalid endpoint");
    const url = new URL(`https://${bucket}.s3.${region}.amazonaws.com/${key.split("/").map(encodeURIComponent).join("/")}`);
    if (version) url.search = "?versionId=" + encodeURIComponent(version);
    const headers = { "x-amz-expected-bucket-owner": account };
    if (body) Object.assign(headers, {
      "x-amz-checksum-sha256": sha(body, "base64"),
      "x-amz-server-side-encryption": "aws:kms",
      "x-amz-server-side-encryption-aws-kms-key-id": kms,
    });
    if (until) Object.assign(headers, {
      "x-amz-object-lock-mode": "COMPLIANCE",
      "x-amz-object-lock-retain-until-date": until,
    });
    const signed = sign({ method, url: url.href, region, service: "s3", credentials, headers, body });
    const res = await request(url, { method, headers: signed, body, redirect: "error", signal: AbortSignal.timeout(15000) });
    const id = res.headers.get("x-amz-version-id");
    const bytes = Buffer.from(await res.arrayBuffer());
    if (method !== "DELETE") requireProof(res.status === 200 && id && id !== "null", "missing version or failed " + method);
    return { id, bytes, status: res.status, requestId: res.headers.get("x-amz-request-id"),
      mode: res.headers.get("x-amz-object-lock-mode"), until: res.headers.get("x-amz-object-lock-retain-until-date") };
  };
}

export function denied(response) {
  requireProof(response.status === 403 && /<Code>AccessDenied<\/Code>/.test(response.bytes.toString()), "expected S3 AccessDenied");
}

export async function control(probe, bucket) {
  // Dedicated versioned, lock-enabled test bucket with NO default retention.
  const key = "d5-control/" + randomUUID();
  const body = "synthetic-control";
  const free = await probe(bucket, key, "PUT", null, body);
  const locked = await probe(bucket, key, "PUT", null, body, new Date(Date.now() + 86400000).toISOString());
  requireProof(free.id !== locked.id, "control versions coincide");
  const before = await probe(bucket, key, "GET", free.id);
  requireProof(before.id === free.id && !before.mode && !before.until && before.bytes.toString() === body, "control is not unlocked");
  denied(await probe(bucket, key, "DELETE", locked.id));
  const removed = await probe(bucket, key, "DELETE", free.id);
  requireProof(removed.status === 204 && removed.id === free.id, "unlocked delete not permitted");
  const after = await probe(bucket, key, "GET", locked.id);
  requireProof(after.id === locked.id && after.mode === "COMPLIANCE" && Date.parse(after.until) > Date.now()
    && after.bytes.equals(before.bytes), "locked control changed");
  return { locked: locked.id, deleted: free.id };
}

export async function substitution(probe, record, archive) {
  const { bucket, objectKey, versionId, retainUntilDate, sha256Checksum } = record;
  const payload = "synthetic-substitution-" + randomUUID();
  const other = await probe(bucket, objectKey, "PUT", null, payload, retainUntilDate);
  const latest = await probe(bucket, objectKey, "GET");
  requireProof(other.id !== versionId && latest.id === other.id && latest.bytes.toString() === payload
    && sha(latest.bytes) !== sha256Checksum, "latest version did not change");
  const pinned = await probe(bucket, objectKey, "GET", versionId);
  requireProof(pinned.id === versionId && sha(pinned.bytes) === sha256Checksum && pinned.mode === "COMPLIANCE"
    && Date.parse(pinned.until) === Date.parse(retainUntilDate) && Date.parse(pinned.until) > Date.now(),
    "pinned evidence changed");
  requireProof((await archive.verifyExistingRecord(record)).ok, "original not verified");
  const negative = await archive.verifyExistingRecord({ ...record, versionId: other.id });
  requireProof(!negative.ok && negative.reason?.includes("checksum mismatch"), "substitution not rejected by digest");
  return { other, pinned };
}

export function selectorsMatch(selectors, bucket) {
  return selectors?.some(({ FieldSelectors: fields }) => {
    const only = (name, op, value) => fields.some(f => f.Field === name && f[op]?.length === 1 && f[op][0] === value);
    return fields.length === 3 && only("eventCategory", "Equals", "Data")
      && only("resources.type", "Equals", "AWS::S3::Object")
      && only("resources.ARN", "StartsWith", "arn:aws:s3:::" + bucket + "/");
  });
}

export function matches(event, expected, ctx) {
  const p = event.requestParameters;
  return !!event.eventID && !!expected.requestId && event.requestID === expected.requestId &&
    event.eventSource === "s3.amazonaws.com" && event.eventCategory === "Data" &&
    event.awsRegion === ctx.region && event.recipientAccountId === ctx.account &&
    event.userIdentity?.arn === ctx.principal && event.eventName === expected.name &&
    p?.bucketName === ctx.bucket && p.key === ctx.key &&
    (expected.name === "PutObject" || p.versionId === expected.version) &&
    event.errorCode === expected.error;
}

// AWS CLI v2 performs signed control-plane calls and paginated log discovery.
// Pin its credentials to the same session used by the probe. Never log raw events.
export function trailReader(ctx, credentials, run) {
  const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
    AWS_ACCESS_KEY_ID: credentials.accessKeyId, AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
    ...(credentials.sessionToken ? { AWS_SESSION_TOKEN: credentials.sessionToken } : {}),
    AWS_PAGER: "", AWS_CONFIG_FILE: process.platform === "win32" ? "NUL" : "/dev/null" };
  const cli = run ?? function (...args) {
    try {
      return JSON.parse(execFileSync("aws", [...args, "--region", ctx.region, "--output", "json"], {
        env, timeout: 20000, maxBuffer: 8388608, stdio: ["ignore","pipe","pipe"],
      }));
    } catch { throw new Error("D5 AWS CLI v2 failed: " + args.slice(0,2).join(" ")); }
  }
  const caller = cli("sts", "get-caller-identity");
  requireProof(caller.Account === ctx.account && caller.Arn === ctx.principal, "unexpected principal");
  const trail = cli("cloudtrail", "get-trail", "--name", ctx.trail).Trail;
  requireProof(trail.TrailARN === ctx.trail && trail.S3BucketName !== ctx.bucket && trail.LogFileValidationEnabled &&
    cli("cloudtrail", "get-trail-status", "--name", ctx.trail).IsLogging, "inactive or unexpected trail");
  requireProof(selectorsMatch(cli("cloudtrail", "get-event-selectors", "--trail-name", ctx.trail).AdvancedEventSelectors,
    ctx.bucket), "missing Terraform archive selector");
  const seen = new Set();
  return async function* read(probe, deadline) {
    const prefix = [trail.S3KeyPrefix, "AWSLogs", ctx.account, "CloudTrail", ctx.region].filter(Boolean).join("/");
    const days = new Set([ctx.start, Date.now()].map(t => new Date(t).toISOString().slice(0,10).replaceAll("-", "/")));
    for (const day of days) {
      if (Date.now() >= deadline) return;
      const files = cli("s3api", "list-objects-v2", "--bucket", trail.S3BucketName,
        "--expected-bucket-owner", ctx.account, "--prefix", prefix + "/" + day + "/").Contents ?? [];
      for (const file of files) {
        if (Date.now() >= deadline) return;
        if (seen.has(file.Key) || !file.Key.endsWith(".json.gz") || Date.parse(file.LastModified) < ctx.start - 300000) continue;
        requireProof(file.Size <= 16777216, "oversized trail log");
        const log = await probe(trail.S3BucketName, file.Key, "GET");
        const records = JSON.parse(gunzipSync(log.bytes, { maxOutputLength: 67108864 })).Records;
        seen.add(file.Key);
        yield* records;
      }
    }
  };
}

export async function pollEvents(ctx, expected, read, probe, timeout = 900000) {
  const deadline = Date.now() + timeout;
  const found = new Map();
  requireProof(expected.length === 3 && expected.every(item => item.requestId && item.version) && new Set(expected.map(e => e.requestId)).size === 3, "missing independent requests");
  do {
    for await (const event of read(probe, deadline)) {
      if (Date.now() > deadline) break;
      for (const item of expected) if (matches(event, item, ctx)) {
        found.set(item.name, { operation: item.name, eventId: event.eventID, requestId: item.requestId, version: item.version });
      }
      if (found.size === 3) return [...found.values()];
    }
    await sleep(Math.max(0, Math.min(15000, deadline - Date.now())));
  } while (Date.now() < deadline);
  throw new Error("D5 NOT_QUALIFIED: incomplete delivered CloudTrail events");
}
