import React from "react";

export function EvaluationsPage() {
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">Deterministic Evaluations</h1>
      <div className="rounded-lg border border-slate-200 bg-white p-5 space-y-3 text-sm text-slate-700">
        <p>
          Handrail ships an offline deterministic multi-family evaluation suite covering <strong>22 fixtures</strong> in{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">tests/fixtures/eval-tasks.json</code> plus{" "}
          <strong>108 red-team cases</strong>.
        </p>
        <ul className="list-disc pl-5 space-y-1 text-xs text-slate-600">
          <li>Prompt injection resistance (authoritative typed arguments vs untrusted model rationale)</li>
          <li>Zero-match, broad-filter row cap, malformed JSON, and escalation refusal gates</li>
          <li>Live LLM adapters (OpenAI, Anthropic, Gemini, Ollama, vLLM) run only when explicitly invoked with keys</li>
        </ul>
        <div className="rounded bg-slate-900 p-3 font-mono text-xs text-slate-100">
          pnpm --filter @handrail/tests test:evals
        </div>
      </div>
    </div>
  );
}
