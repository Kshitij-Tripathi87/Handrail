import type { EdgeCredentialInfo, EdgeGatewayInfo } from "../api";

export type EdgeConnectionState =
  | "not_configured"
  | "waiting_heartbeat"
  | "connected"
  | "stale_policy"
  | "stale_heartbeat"
  | "expired"
  | "revoked"
  | "unknown";

export interface EdgeConnectionAssessment {
  state: EdgeConnectionState;
  label: string;
  healthy: boolean;
  tone: "emerald" | "amber" | "rose" | "sky" | "slate";
  detail: string;
}

const HEARTBEAT_FRESHNESS_MS = 5 * 60_000;

/**
 * Concise status label for Edge gateways and credentials.
 * The five-minute window measures heartbeat recency, not continuous target availability.
 */
export function edgeStatus(
  gateway?: EdgeGatewayInfo,
  credential?: EdgeCredentialInfo,
  now = Date.now()
): string {
  if (credential?.revoked_at || gateway?.status === "revoked") return "Revoked";
  if (credential && Date.parse(credential.expires_at) <= now) return "Expired";
  if (!gateway?.last_heartbeat_at) return credential ? "Waiting for first heartbeat" : "Unknown";
  const age = now - Date.parse(gateway.last_heartbeat_at);
  if (!Number.isFinite(age) || age < 0 || gateway.status !== "connected") return "Unknown";
  return age <= HEARTBEAT_FRESHNESS_MS ? "Recent heartbeat" : "Stale heartbeat";
}

/**
 * Structured Edge readiness assessment distinguishing enrollment from actual
 * outbound heartbeat check-in and active policy watermark parity.
 */
export function assessEdgeConnection(params: {
  gateway?: EdgeGatewayInfo;
  credential?: EdgeCredentialInfo;
  activePolicyVersion?: number | null;
  now?: number;
}): EdgeConnectionAssessment {
  const { gateway, credential, activePolicyVersion, now = Date.now() } = params;

  if (!gateway && !credential) {
    return {
      state: "not_configured",
      label: "Not configured",
      healthy: false,
      tone: "slate",
      detail: "No Edge credential has been enrolled for this environment yet.",
    };
  }

  if (credential?.revoked_at || gateway?.status === "revoked") {
    return {
      state: "revoked",
      label: "Revoked",
      healthy: false,
      tone: "rose",
      detail: "This Edge credential was revoked and can no longer authenticate or claim work. Enroll a replacement.",
    };
  }

  if (credential && Date.parse(credential.expires_at) <= now) {
    return {
      state: "expired",
      label: "Expired",
      healthy: false,
      tone: "rose",
      detail: `Credential expired at ${credential.expires_at}. Enroll a replacement credential and update your Edge secret store.`,
    };
  }

  if (!gateway?.last_heartbeat_at) {
    return {
      state: "waiting_heartbeat",
      label: "Waiting for first heartbeat",
      healthy: false,
      tone: "amber",
      detail:
        "Credential is enrolled, but the Edge process has not checked in yet. Start the Edge container on your network and verify outbound HTTPS egress.",
    };
  }

  const lastMs = Date.parse(gateway.last_heartbeat_at);
  const age = now - lastMs;
  if (!Number.isFinite(age) || age < 0 || gateway.status !== "connected") {
    return {
      state: "unknown",
      label: "Unknown",
      healthy: false,
      tone: "slate",
      detail: `Edge reported status '${gateway.status}' with heartbeat timestamp '${gateway.last_heartbeat_at}'. Inspect Edge logs.`,
    };
  }

  if (age > HEARTBEAT_FRESHNESS_MS) {
    const minutesAgo = Math.max(1, Math.round(age / 60_000));
    return {
      state: "stale_heartbeat",
      label: "Stale heartbeat",
      healthy: false,
      tone: "amber",
      detail: `Last heartbeat was ${minutesAgo} minute(s) ago (${gateway.last_heartbeat_at}). Verify the Edge process is running and can reach the Control Plane.`,
    };
  }

  if (
    typeof activePolicyVersion === "number" &&
    activePolicyVersion > 0 &&
    gateway.bundle_version < activePolicyVersion
  ) {
    return {
      state: "stale_policy",
      label: "Stale policy watermark",
      healthy: false,
      tone: "amber",
      detail: `Edge checked in recently on policy bundle v${gateway.bundle_version}, behind active policy v${activePolicyVersion}. Wait for bundle refresh or inspect Edge logs.`,
    };
  }

  return {
    state: "connected",
    label: "Recent heartbeat",
    healthy: true,
    tone: "emerald",
    detail: `Authenticated outbound check-in observed at ${gateway.last_heartbeat_at} (policy bundle v${gateway.bundle_version}).`,
  };
}
