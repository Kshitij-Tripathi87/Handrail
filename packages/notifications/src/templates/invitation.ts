import type { OutboundEmailMessage } from "../provider.js";

export interface InvitationTemplateInput {
  invitationId: string;
  organizationName: string;
  recipientEmail: string;
  roles: string[];
  acceptBaseUrl: string;
  rawToken: string;
  expiresAtIso: string;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Builds a short-lived HTTPS one-time invitation acceptance email.
 * Rejects non-HTTPS base URLs (except explicit loopback in tests if caller supplies it? No: strict HTTPS by default).
 */
export function renderInvitationEmail(
  input: InvitationTemplateInput,
  options: { allowHttpLoopback?: boolean } = {}
): OutboundEmailMessage {
  const base = new URL(input.acceptBaseUrl);
  const isLoopback = base.hostname === "127.0.0.1" || base.hostname === "localhost";
  if (base.protocol !== "https:" && !(options.allowHttpLoopback && isLoopback && base.protocol === "http:")) {
    throw new Error("Invitation acceptance URL must use HTTPS");
  }
  if (base.username || base.password || base.hash) {
    throw new Error("Invitation acceptance URL must not contain credentials or fragment");
  }

  const acceptUrl = new URL("/invitations/accept", base);
  acceptUrl.hash = `token=${encodeURIComponent(input.rawToken)}`;
  const roleList = input.roles.join(", ");

  const subject = `You have been invited to ${input.organizationName} on Handrail`;
  const textBody = [
    `You have been invited to join ${input.organizationName} on Handrail.`,
    `Assigned role(s): ${roleList}`,
    `This one-time invitation expires at ${input.expiresAtIso}.`,
    "",
    `Accept invitation: ${acceptUrl.toString()}`,
    "",
    "Sign in with your organization OIDC identity provider using the invited verified email address.",
    "If you did not expect this invitation, you can ignore this message.",
  ].join("\n");

  const htmlBody = [
    `<p>You have been invited to join <strong>${escapeHtml(input.organizationName)}</strong> on Handrail.</p>`,
    `<p>Assigned role(s): <code>${escapeHtml(roleList)}</code></p>`,
    `<p>This one-time invitation expires at <code>${escapeHtml(input.expiresAtIso)}</code>.</p>`,
    `<p><a href="${escapeHtml(acceptUrl.toString())}">Accept Handrail Invitation</a></p>`,
    `<p>Sign in with your organization OIDC identity provider using the invited verified email address.</p>`,
  ].join("");

  return {
    idempotencyKey: `invite:${input.invitationId}`,
    to: input.recipientEmail.trim().toLowerCase(),
    subject,
    textBody,
    htmlBody,
  };
}
