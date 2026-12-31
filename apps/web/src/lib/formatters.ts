const ACTION_DISPLAY_NAMES: Record<string, string> = {
  "customer.set_support_tier": "Update customer support tier",
  "customer.set_support_tier@1": "Update customer support tier",
};

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Translates internal dot/snake operation identifiers into calm, plain-English titles
 * while keeping the exact identifier available as secondary monospace metadata.
 */
export function formatActionTitle(actionName: string): string {
  const trimmed = actionName.trim();
  if (!trimmed) return "Agent action";
  if (ACTION_DISPLAY_NAMES[trimmed]) return ACTION_DISPLAY_NAMES[trimmed];
  const withoutVersion = trimmed.replace(/@\d+$/, "");
  if (ACTION_DISPLAY_NAMES[withoutVersion]) return ACTION_DISPLAY_NAMES[withoutVersion];

  const parts = withoutVersion.split(/[._-]+/).filter(Boolean);
  if (parts.length === 0) return trimmed;
  return parts
    .map((word, index) => (index === 0 ? word[0].toUpperCase() + word.slice(1) : word.toLowerCase()))
    .join(" ");
}

/**
 * Formats an actor identifier for human display: prefers the readable email/subject
 * when it matches the active session, otherwise shortens raw UUIDs cleanly.
 */
export function formatActorName(
  actor: string | null | undefined,
  currentSession?: { id?: string; subject?: string } | null
): string {
  if (!actor) return "System";
  if (currentSession?.id && actor === currentSession.id && currentSession.subject) {
    return currentSession.subject;
  }
  if (UUID_PATTERN.test(actor)) {
    return `${actor.slice(0, 8)}…`;
  }
  return actor;
}

/**
 * Derives 2-letter uppercase monogram initials for avatar chips and table status badges.
 */
export function initialsForActor(subject: string | null | undefined): string {
  if (!subject) return "HR";
  const local = subject.split("@")[0] ?? subject;
  const parts = local.split(/[._\-\s]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
  }
  return local.slice(0, 2).toUpperCase() || "HR";
}

/**
 * Strips raw UUID suffixes from operational alert titles so headlines stay readable
 * while the full ID remains accessible in secondary mono metadata.
 */
export function cleanOperationalTitle(title: string): string {
  return title.replace(/\s*\([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\)/gi, "").trim();
}

export function formatShortId(id: string | null | undefined, length = 8): string {
  if (!id) return "—";
  return id.length > length ? id.slice(0, length) : id;
}

export function formatClockUtc(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return `${iso.slice(11, 16)} UTC`;
}

export function formatShortTimestamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  if (iso.length >= 16) {
    return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
  }
  return iso;
}

export function formatRelativeDuration(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "—";
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "—";
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}
