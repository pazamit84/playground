---
id: T-033
title: Add OpenTelemetry metrics and tracing, the Prometheus /metrics endpoint, and wire the consumer and HTTP observers
milestone: M4
status: todo
depends_on: [T-018]
size: M
---

# T-033: Add OpenTelemetry metrics and tracing, the Prometheus /metrics endpoint, and wire the consumer and HTTP observers

## Context
NFR-10 requires consumer lag, failed-event count and negative-balance count as metrics, with
alerts. NFR-1 and NFR-2 are measured through latency histograms. Metrics use the OpenTelemetry
metrics API and are exposed for Prometheus at `/metrics` on a separate internal port. Traces use
`@opentelemetry/sdk-node` with auto-instrumentation for `http`, `fastify`, `pg` and `aws-sdk`.
The consumer (T-010) and the server (T-012) already expose observer hooks, so this task only adds
the observability module and wires it in the two entrypoints.

## Objective
Both roles start with telemetry. `GET :9464/metrics` shows every instrument below, and the
consumer and HTTP metrics change when events are processed and requests are served.

## Scope
**In scope**
- `src/observability/metrics.ts`, `src/observability/instrumentation.ts`, `src/observability/observers.ts`.
- `src/worker/main.ts` and `src/api/main.ts`: pass the observers.
- `package.json`: the `start:*` scripts gain `--import ./dist/observability/instrumentation.js`.
- `Dockerfile`: the same `--import` flag in `CMD`.
- Tests.

**Out of scope** (handled elsewhere: do not implement)
- Refreshing the database-derived gauges → T-034 (it calls `setGauge`)
- CloudWatch SQS alarms and alert routing: infrastructure. They are listed in the runbook
  section below for whoever provisions them

## Inputs from dependencies
- T-010: `ConsumerObserver.onProcessed({ eventType, outcome, reason, publishedAt, committedAt, durationMs })`,
  passed as `runConsumer({ …, observer })`.
- T-012: `HttpObserver.onResponse({ routeId, method, statusCode, durationMs, authzDenied })`,
  passed as `buildServer({ …, httpObserver })`.
- T-018: `src/worker/main.ts` (`startWorker`), `src/api/main.ts` (`startApi`), `Dockerfile` with
  `CMD ["node", "dist/api/main.js"]`. Config `metricsPort` (default 9464).
- T-001: `@opentelemetry/sdk-node@^0.301.2`, `@opentelemetry/api@~1.10.0`,
  `@opentelemetry/exporter-prometheus@^0.301.2`, `@opentelemetry/auto-instrumentations-node@^0.83.1`
  installed. The scripts `start:api` → `node dist/api/main.js` and `start:worker` → `node dist/worker/main.js`.

## Implementation details
**Files**
| Action | Path | Notes |
|--------|------|-------|
| create | `src/observability/metrics.ts` | instruments and `setGauge` |
| create | `src/observability/instrumentation.ts` | the SDK bootstrap, loaded with `--import` |
| create | `src/observability/observers.ts` | `consumerMetricsObserver`, `httpMetricsObserver` |
| modify | `src/worker/main.ts` | pass `observer: consumerMetricsObserver` |
| modify | `src/api/main.ts` | pass `httpObserver: httpMetricsObserver` |
| modify | `package.json` | `start:api`: `node --import ./dist/observability/instrumentation.js dist/api/main.js`, same for the worker |
| modify | `Dockerfile` | `CMD ["node", "--import", "./dist/observability/instrumentation.js", "dist/api/main.js"]` |
| create | `test/integration/observability/metrics.test.ts` | |

**Follow the pattern in:** `src/shared/logger.ts` (T-001): a module-level singleton with a small API.

**Libraries**
| Library and version | Use it for | Add to manifest in this task? |
|---------------------|------------|-------------------------------|
| `@opentelemetry/api@~1.10.0` | `metrics.getMeter('balance-service')`, instruments | no (already present) |
| `@opentelemetry/sdk-node@^0.301.2` | `NodeSDK`. Its `metrics` re-export (`MeterProvider`) in tests. Don't import `@opentelemetry/sdk-metrics` directly (transitive) | no (already present) |
| `@opentelemetry/exporter-prometheus@^0.301.2` | `PrometheusExporter({ port })` as the metric reader. Replaces the deprecated `prom-client` | no (already present) |
| `@opentelemetry/auto-instrumentations-node@^0.83.1` | `getNodeAutoInstrumentations`, with only http, fastify, pg and aws-sdk enabled | no (already present) |

**Contracts to implement** (instrument names are fixed; dashboards and alerts use them)
```ts
// src/observability/metrics.ts
export const instruments: {
  eventApplyLagSeconds: Histogram;      // 'event_apply_lag_seconds'  {event_type}  (commit time − SQS SentTimestamp)
  eventApplyDurationSeconds: Histogram; // 'event_apply_duration_seconds' {event_type}
  eventsProcessedTotal: Counter;        // 'events_processed_total' {event_type, outcome, reason}
  httpRequestDurationSeconds: Histogram;// 'http_request_duration_seconds' {route, status}
  httpRequestsTotal: Counter;           // 'http_requests_total' {route, status}
  authzDeniedTotal: Counter;            // 'authz_denied_total' {route, reason}
};
export type GaugeName = 'failed_events_open' | 'failed_event_oldest_age_seconds' | 'pending_refunds_open'
  | 'negative_balances' | 'reconciliation_discrepancies' | 'reconciliation_last_success_timestamp'
  | 'ledger_default_partition_rows';
export function setGauge(name: GaugeName, value: number): void;   // backed by ObservableGauges reading the last value
// src/observability/observers.ts
export const consumerMetricsObserver: ConsumerObserver;
export const httpMetricsObserver: HttpObserver;
```

**Behavior and rules**
- **instrumentation.ts** (runs before the app through `--import`):
  - If `OTEL_TRACES_EXPORTER` is unset, set it to `'none'`, so no collector is required.
    Operations can set `otlp` later.
  - Start `new NodeSDK({ serviceName: process.env.OTEL_SERVICE_NAME ?? 'balance-service', metricReader: new PrometheusExporter({ port: Number(process.env.METRICS_PORT ?? 9464) }), instrumentations: [getNodeAutoInstrumentations({ … only http, fastify, pg, aws-sdk enabled … })] })`.
  - Shut it down on SIGTERM after the app's own shutdown, using `process.once('beforeExit')`.
- **Histogram buckets** (seconds): the lag uses
  `[0.1, 0.25, 0.5, 1, 2, 3, 5, 10, 30, 60, 300]`, and the duration and HTTP histograms use
  `[0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2, 5]`. Set them via the instrument `advice`.
- **Consumer observer:** lag = `(committedAt − publishedAt) / 1000` and duration = `durationMs / 1000`,
  each with label `event_type`. The counter gets labels `{ event_type, outcome, reason: reason ?? '' }`.
- **HTTP observer:** `route = routeId` (bounded cardinality, never the raw URL), `status = String(statusCode)`.
  `authzDenied` non-null → increment `authz_denied_total{route, reason}`.
- **Gauges** are ObservableGauges whose callbacks report the last `setGauge` value (absent until set).
- **Alert reference** (write it as a comment block at the top of `metrics.ts` for whoever
  provisions alerting):
  - lag p95 > 5 s for 10 min (warn); SQS `ApproximateAgeOfOldestMessage` > 60 s for 2 min (page);
    DLQ visible > 0 (page)
  - failed rate > 0.1% over 15 min (warn); `failed_event_oldest_age_seconds` > 3,600 (page);
    `negative_balances` increase (warn)
  - apply duration p95 > 200 ms (warn); HTTP p95 > 300 ms on balance and history routes,
    > 2 s on fees (warn); 5xx > 1% for 5 min (page)
  - `authz_denied_total` > 10× baseline (warn); `reconciliation_discrepancies` > 0 (page);
    no reconciliation success in 26 h (page); `ledger_default_partition_rows` > 0 (warn)

## Provides
- `instruments`, `setGauge`, `GaugeName` (`src/observability/metrics.ts`), used by T-034.
- `consumerMetricsObserver`, `httpMetricsObserver`.
- Telemetry-enabled start scripts and Docker `CMD`.

## Acceptance criteria
- [ ] With a `MeterProvider` + `PrometheusExporter` on a free port in the test, recording through the observers exposes `event_apply_lag_seconds`, `events_processed_total{outcome="applied"}`, `http_request_duration_seconds{route="get-vendor-balances"}` and `authz_denied_total`.
- [ ] `setGauge('negative_balances', 3)` shows `negative_balances 3` on `/metrics`.
- [ ] `npm run build && npm run start:api` (with valid env) serves `/metrics` on `METRICS_PORT`.

## Tests
| Type | Case | Input / setup | Expected |
|------|------|---------------|----------|
| integration | consumer metrics | `consumerMetricsObserver.onProcessed` with lag 1.5 s, applied | the histogram count increments in the right bucket, the counter has labels |
| integration | http metrics | `httpMetricsObserver.onResponse` 200 and a 403 with `authzDenied 'tenant'` | duration recorded, `authz_denied_total{reason="tenant"} 1` |
| integration | gauges | `setGauge` for every `GaugeName` | each appears with its value |
| integration | bootstrap | spawn `node --import ./dist/observability/instrumentation.js -e "setTimeout(()=>{},1500)"` with `METRICS_PORT` free, fetch `/metrics` | 200 |

## Definition of done
- [ ] All acceptance criteria met and listed tests implemented
- [ ] Project test, lint, type-check and format commands pass
- [ ] Code follows the coding standards of `/delivery:developer`
- [ ] No changes outside the scope above
- [ ] `status: done` set in this file within the same PR
