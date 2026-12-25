# Handrail — engineering handoff v1.0

**The controlled execution layer for AI agents.**

This package consolidates the founder's product and technical decisions, the agent architecture, persistent coding brief, design fixtures, and the original planning documents into a single repository-ready folder. It contains specifications and starter artifacts, not a working application. Do not deploy the SQL or policy to production as-is.

## Start development

1. Extract the entire `Handrail/` folder. Open it as the coding workspace (or copy these files into the actual Handrail repository after inspecting existing files; do not overwrite existing work blindly).
2. Read root `AGENTS.md` and `CONTEXT.md`. Read the three current Markdown specifications in `docs/` completely. Use Markdown for engineering context and Word/PDF for human review.
3. Inspect repository state and the available runtime. Establish the HR-01–HR-42 traceability matrix, freeze the typed action/state contract, record the threat model, and begin Day 1 of the 21-day development plan. Check the known contract discrepancies in CONTEXT.md before implementing any live execution.
4. Use `starter/policy.yaml` and `starter/001_init.sql` as reviewed design inputs. They are intentionally incomplete and must be adapted and tested. Place implemented, reviewed migrations and policy code inside the actual project structure; do not treat these fixtures as production controls.
5. Work through the plan with reproducible, actual test evidence. Report any missing infrastructure or unrun tests. Default to shadow/disabled until controls are proven; the 30-day customer pilot is shadow-only, and a customer live phase needs separate authorization.

## Coding agent kickoff prompt

> You are the senior product builder, architect and engineer for Handrail. Read AGENTS.md and CONTEXT.md, then the PRD, technology stack and application design in docs/. Treat them as the governing project baseline. Inspect the repository and current environment, map implementation gaps to the HR requirements and acceptance criteria, resolve the documented contract discrepancies, and begin Day 1 of the 21-day implementation plan. Build the smallest real vertical slice with the specified authority boundaries. Continue autonomously within authorized development scope, verify actual behavior, record evidence and update persistent status. Do not fabricate capabilities, test results, repository state, customer permissions or deployments.

## Contents and reading order

| Path | Purpose |
| --- | --- |
| `AGENTS.md` | Agent/worker architecture, runtime tools and communication, engineering agent rules |
| `CONTEXT.md` | Persistent mission, scope, stack, decisions, development process and release gates |
| `docs/Handrail_PRD.md` | Current requirements and acceptance catalogue; contains revised pilot/demo decisions |
| `docs/Handrail_Technology_Stack.md` | Technical stack, module allocation, verification and deployment |
| `docs/Handrail_Application_Design.md` | Web and planned desktop product experience |
| `docs/handrail_master_plan.md` | Original consolidated plan, including commercial hypotheses; earlier baseline |
| `docs/word/` | Four previously delivered DOCX documents |
| `docs/pdf/` | Three existing rendered PDF review copies (PRD, stack and application design) |
| `docs/architecture/` | Graphviz diagram sources, rendered PNGs and standalone Mermaid diagrams extracted from the Markdown |
| `starter/` | Original starter policy, state DB migration and fixture notes |
| `tools/build_handrail_docx.py` | Rebuild Word documents from Markdown and Graphviz diagrams |
| `MANIFEST.sha256` | SHA-256 checksums of packaged files, excluding the manifest itself |

**Precedence:** founder-approved decisions and the revised PRD supersede the earlier master plan where they conflict. The seven-minute demo is real synthetic execution in a disposable target, not live customer execution. The 30-day partner pilot is shadow-only. The proposed desktop client, additional connectors and model-assisted analysis are later scope. Pricing and commercial metrics are hypotheses.

## Document rebuild (optional)

The supplied review documents are ready to open. To regenerate, install Python 3.10+ with `python-docx` and `Pillow`, and install Graphviz (`dot` on your PATH). From the extracted folder run:

```sh
python -m pip install python-docx Pillow
python tools/build_handrail_docx.py
```

The adapted builder writes four new DOCX files and three PNG diagrams to `generated_docs/`, leaving the reference copies unchanged. It is a documentation tool, not Handrail's application build. Standalone `.mmd` files preserve the Mermaid source; use a compatible Mermaid renderer if desired. Rebuild pagination can differ by installed fonts and viewer.

## Integrity

From inside this folder on platforms with `sha256sum`, run `sha256sum -c MANIFEST.sha256` before making changes. The manifest is an integrity inventory for the handoff, not a digital signature or production evidence mechanism. It will naturally become stale as you implement the product.
