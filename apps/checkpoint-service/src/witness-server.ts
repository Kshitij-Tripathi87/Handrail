import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import { MerkleConsistencyProofV1Schema, SignedTreeHeadV1Schema } from "@handrail/contracts";
import type { HandrailTelemetry } from "@handrail/observability";
import { WitnessRejectionError } from "./adapters/witness.js";
import type { CheckpointWitness } from "./interfaces.js";

const SubmitTreeHeadBodySchema = z.object({
  signedTreeHead: SignedTreeHeadV1Schema,
  consistencyProof: MerkleConsistencyProofV1Schema.nullable().optional(),
});

function constantTimeEquals(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export interface WitnessServerOptions {
  witness: CheckpointWitness;
  serviceAuthToken: string;
  requiredMtlsFingerprint?: string;
  telemetry?: HandrailTelemetry;
}

/**
 * Standalone HTTP server for the Independent Checkpoint Witness (ADR-015, D2.5/D5, PR-G P2).
 * Must run in an isolated administrative trust domain with its own database and signing key.
 */
export function buildWitnessServer(opts: WitnessServerOptions): FastifyInstance {
  if (!opts.serviceAuthToken || opts.serviceAuthToken.trim().length < 16) {
    throw new Error("Witness server requires a serviceAuthToken of at least 16 characters");
  }
  const requiredMtls = opts.requiredMtlsFingerprint?.trim();
  const app = Fastify({ logger: false });

  const requireServiceAuth = (req: FastifyRequest): boolean => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
    const token = authHeader.slice("Bearer ".length).trim();
    if (!constantTimeEquals(token, opts.serviceAuthToken)) return false;
    if (requiredMtls) {
      const incomingMtls =
        typeof req.headers["x-handrail-mtls-fingerprint"] === "string"
          ? req.headers["x-handrail-mtls-fingerprint"].trim()
          : "";
      if (!incomingMtls || !constantTimeEquals(incomingMtls, requiredMtls)) {
        return false;
      }
    }
    return true;
  };

  app.get("/healthz", async () => {
    return {
      status: "ok",
      witnessId: opts.witness.witnessId,
      trustDomain: opts.witness.trustDomain,
      isTestDouble: opts.witness.isTestDouble,
    };
  });

  app.get("/metrics", async (_req, reply) => {
    if (!opts.telemetry) {
      return reply.type("text/plain; version=0.0.4; charset=utf-8").send("");
    }
    return reply.type("text/plain; version=0.0.4; charset=utf-8").send(opts.telemetry.toPrometheusText());
  });

  // Public verification keys are non-secret and readable by both Checkpoint Service and offline auditors.
  app.get("/v1/witness/keys", async () => {
    const keys = await opts.witness.getPublicKeys();
    return { keys };
  });

  app.post("/v1/witness/tree-heads", async (req, reply) => {
    if (!requireServiceAuth(req)) {
      return reply.code(401).send({ error: "Unauthorized witness submission" });
    }
    const parsed = SubmitTreeHeadBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid tree head payload" });
    }
    try {
      const receipt = await opts.witness.submitTreeHead({
        signedTreeHead: parsed.data.signedTreeHead,
        consistencyProof: parsed.data.consistencyProof ?? null,
      });
      return receipt;
    } catch (err) {
      if (err instanceof WitnessRejectionError) {
        if (
          err.code === "WITNESS_FORK_DETECTED" ||
          err.code === "WITNESS_ROLLBACK_DETECTED" ||
          err.code === "WITNESS_CONSISTENCY_FAILED"
        ) {
          return reply.code(409).send({ code: err.code, error: err.message });
        }
        if (err.code === "WITNESS_UNTRUSTED_LOG_KEY" || err.code === "WITNESS_INVALID_STH_SIGNATURE") {
          return reply.code(400).send({ code: err.code, error: err.message });
        }
        return reply.code(503).send({ code: err.code, error: err.message });
      }
      return reply.code(500).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get<{ Params: { logId: string } }>("/v1/witness/logs/:logId/latest", async (req, reply) => {
    if (!requireServiceAuth(req)) {
      return reply.code(401).send({ error: "Unauthorized witness head query" });
    }
    const latest = await opts.witness.getLatestObservedHead(req.params.logId);
    if (!latest) {
      return reply.code(404).send({ error: "No observed tree head for logId" });
    }
    return latest;
  });

  return app;
}
