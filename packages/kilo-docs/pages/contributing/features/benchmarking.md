---
title: "Benchmarking"
description: "Current evaluation evidence and roadmap for benchmarking Kilo Code"
---

# Benchmarking

{% callout type="info" title="Status" %}
Partial - inspected repositories show a cloud `model-eval-ingest` promotion sync and a cloud `auto-routing-benchmark` worker. `kilo run --auto` and `kilo --auto` are implemented and documented. Harbor adapters, ATIF traces, Opik workflows, and private `kilo-bench` commands remain unverified roadmap items.
{% /callout %}

## Overview

Benchmarking should answer two questions:

1. How do models compare when used by same Kilo Code agent?
2. How do agents or Kilo Code versions compare when used with same model?

This page separates inspected repository evidence from roadmap. It does not guarantee private benchmark tooling or external adapters are available to contributors.

{% callout type="info" %}
Benchmarking is separate from [production observability](/docs/contributing/features/agent-observability). Observability monitors real sessions. Benchmarking runs controlled evaluation tasks.
{% /callout %}

## Current evidence

| Capability | Status | Evidence and limits |
|---|---|---|
| Cloud auto-routing benchmark | Current service | Cloud `auto-routing-benchmark` worker runs classifier and decider benchmarks in containers using real `kilo run --format json --auto` sessions and publishes `kilo-auto/efficient` and `kilo-auto/frontier` routing tables |
| Autonomous CLI invocation | Current | `kilo run --auto` and `kilo --auto` are implemented and documented in the [CLI reference](/docs/code-with-ai/platforms/cli) |
| Cloud model eval ingest | Current service | Static source inspection found `services/model-eval-ingest/` promotion sync surface |
| Private `kilo-bench` internals | Not verified here | Private repository scripts, adapter behavior, and supported local commands are outside inspected docs scope |
| Live production enablement | Not verified here | Static source does not prove deployment, rollout, retention, or vendor configuration |

## Roadmap

| Capability | Status | Intended use |
|---|---|---|
| Contributor-facing Harbor adapter | Unverified roadmap | Run Kilo CLI autonomously in controlled evaluation environments |
| ATIF trajectory adapter | Unverified roadmap | Emit structured step-level traces for comparison |
| Opik integration | Unverified roadmap | Ingest traces and compare evaluation runs |
| Standard model comparison workflow | Planned | Compare quality, cost, and wall-clock time across models |
| Standard agent comparison workflow | Planned | Compare agents or Kilo Code versions on same tasks |
| Custom task-set template | Planned | Build focused regression or capability suites |
| CI regression suite | Planned | Run stable subset before release |

## Cloud model-eval-ingest evidence

Static source inspection found cloud `model-eval-ingest` service for promotion sync. Treat this as current repository-defined surface only. Validate deployed environment and operational behavior separately before making production claims.

## Cloud auto-routing benchmark evidence

Static source inspection found the cloud `services/auto-routing-benchmark/` worker. Its classifier and decider benchmarks run real `kilo run --format json --auto` sessions in containers and publish the `kilo-auto/efficient` and `kilo-auto/frontier` routing tables. Validate deployed environment and published routing tables separately before making production claims.

## Proposed evaluation design

Broader design can use open-source evaluation components if adapter availability is verified during implementation.

| Component | Roadmap role | Verification needed |
|---|---|---|
| [Harbor](https://harborframework.com) | Evaluation harness and datasets | Confirm supported Kilo adapter and invocation contract |
| [ATIF](https://harborframework.com/docs/agents/trajectory-format) | Structured trajectories | Confirm emitted fields and reasoning-data policy |
| [Opik](https://www.comet.com/docs/opik) | Trace ingestion and analysis | Confirm Harbor integration setup and Kilo adapter support |
| Terminal-Bench or other datasets | Controlled tasks | Confirm versions, licensing, and task selection |

Potential architecture:

```text
Evaluation task set
  -> controlled trial environment
  -> verified Kilo adapter
  -> model request
  -> result and optional trajectory artifacts
  -> smoke validation, aggregate analysis, or trace analysis
```

## Proposed comparison dimensions

| Comparison | Fixed input | Variable | Measures |
|---|---|---|---|
| Model comparison | Kilo Code agent and task set | Model | Completion, cost, and wall-clock time |
| Agent comparison | Model and task set | Agent or Kilo Code version | Completion, cost, and wall-clock time |
| Trace analysis | Evaluation task | Run trajectory | Tool choices, errors, and repeated steps |

## Command verification requirement

`kilo run --auto` and `kilo --auto` are implemented and documented in the [CLI reference](/docs/code-with-ai/platforms/cli), and auto-routing benchmark cases invoke `kilo run --format json --auto` in containers. Do not document `opik harbor run -a kilo` or private `kilo-bench` workflow commands as ready-to-run interfaces until the Harbor adapter and Opik ingestion path are verified in the relevant repository.

## Future deliverables

- Verify Harbor adapter ownership and availability
- Define ATIF export fields and data-handling policy
- Validate Opik ingestion path before publishing commands
- Publish contributor workflow only after local reproduction succeeds
- Add a stable regression subset when cost and runtime allow

## References

- [Harbor Framework Documentation](https://harborframework.com/docs)
- [ATIF Specification](https://github.com/laude-institute/harbor/blob/main/docs/rfcs/0001-trajectory-format.md)
- [Opik Harbor Integration](https://www.comet.com/docs/opik/integrations/harbor)
