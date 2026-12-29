import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { z } from "zod";
import { CheckpointSubmissionMessageV1Schema } from "@handrail/contracts";
import type { CheckpointService } from "./service.js";

const SubmitBatchBodySchema = z.object({
  submissions: z.array(CheckpointSubmissionMessageV1Schema).min(1).max(100),
});

function constantTimeEquals(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a, "utf8").digest();
  const hb = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(ha, hb);
}

export interface CheckpointServerOptions {
  service: CheckpointService;
  /** Shared cross-account service bearer token (or mTLS proxy header secret in AWS Account B). */
  serviceAuthToken: string;
}

/**
 * Independent HTTP interface for Account B Checkpoint Service (ADR-015, D2.3).
 * Exposes ZERO Control Plane DB access, ZERO signing private keys, and accepts ONLY
 * opaque leaf commitment submissions.
 */
export function buildCheckpointServer(opts: CheckpointServerOptions): FastifyInstance {
  if (!opts.serviceAuthToken || opts.serviceAuthToken.trim().length < 16) {
    throw new Error("Checkpoint server requires a serviceAuthToken of at least 16 characters");
  }
  const app = Fastify({ logger: false });

  const requireServiceAuth = (authHeader: string | undefined): boolean => {
    if (!authHeader || !authHeader.startsWith("Bearer ")) return false;
    const token = authHeader.slice("Bearer ".length).trim();
    return constantTimeEquals(token, opts.serviceAuthToken);
  };

  app.get("/healthz", async () => {
    return opts.service.getHealth();
  });

  app.get("/v1/keys", async () => {
    return opts.service.getPublicKeyBundle();
  });

  app.get("/v1/tree-head/latest", async (_req, reply) => {
    const latest = await opts.service.getLatestAnchoredTreeHead();
    if (!latest) {
      return reply.code(404).send({ error: "No anchored signed tree head exists yet" });
    }
    return latest;
  });

  app.get<{ Querystring: { from?: string; to?: string } }>("/v1/proofs/consistency", async (req, reply) => {
    const from = Number(req.query.from ?? "0");
    const to = req.query.to !== undefined ? Number(req.query.to) : undefined;
    try {
      return await opts.service.getConsistencyProof(from, to);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/v1/checkpoints/submit", async (req, reply) => {
    if (!requireServiceAuth(req.headers.authorization)) {
      return reply.code(401).send({ error: "Unauthorized checkpoint submission" });
    }
    const parsed = SubmitBatchBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? "Invalid submission payload" });
    }
    try {
      const results = await opts.service.processSubmissionBatch(parsed.data.submissions);
      return { results };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.startsWith("SUBMISSION_CONFLICT:")) {
        return reply.code(409).send({ error: msg });
      }
      return reply.code(500).send({ error: msg });
    }
  });

  app.get<{ Params: { submissionId: string } }>("/v1/checkpoints/:submissionId", async (req, reply) => {
    if (!requireServiceAuth(req.headers.authorization)) {
      return reply.code(401).send({ error: "Unauthorized checkpoint receipt query" });
    }
    const receipt = await opts.service.getReceipt(req.params.submissionId);
    if (!receipt) {
      return reply.code(404).send({ error: "Checkpoint submission not found" });
    }
    return receipt;
  });

  return app;
}
