import type { EdgeCredentialInfo, EdgeGatewayInfo } from "../api";

// The five-minute window describes heartbeat recency, not target availability.
export function edgeStatus(gateway?: EdgeGatewayInfo, credential?: EdgeCredentialInfo, now = Date.now()) {
  if (credential?.revoked_at || gateway?.status === "revoked") return "Revoked";
  if (credential && Date.parse(credential.expires_at) <= now) return "Expired";
  if (!gateway?.last_heartbeat_at) return credential ? "Waiting for first heartbeat" : "Unknown";
  const age = now - Date.parse(gateway.last_heartbeat_at);
  if (!Number.isFinite(age) || age < 0 || gateway.status !== "connected") return "Unknown";
  return age <= 5 * 60_000 ? "Recent heartbeat" : "Stale heartbeat";
}
