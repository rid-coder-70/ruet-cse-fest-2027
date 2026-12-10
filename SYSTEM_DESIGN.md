# Night Watch: High-Security & Ultra-Fast (< 8s) Node.js Architecture

**RUET CSE FEST 2K27 AI Hackathon — Mission 01**  
Real-Time Banking Fraud Detection & Dynamic Rule Engine REST API built with **Node.js (Fastify)**.

---

## 1. Latency Budget (< 8s Hard SLA)

Every `POST /decide` request must complete within **8 seconds** (including out-of-order buffering and rule compilation). This architecture targets **~5 ms** for normal events and **~1.5 s** for out-of-order waves.

| Stage | Target Latency | Optimization Strategy |
| :--- | :--- | :--- |
| **HTTP & Security Parsing** | `< 2 ms` | Fastify native JSON parser + `@fastify/helmet` + 256 KB body limit |
| **Idempotency & Validation** | `< 1 ms` | O(1) `Map` lookup + canonical JSON SHA-256 payload hash |
| **OOO Sequence Buffering** | `<= 1500 ms` | Event-driven Promise buffer + `gap_timeout_ms` timer + 7.5s hard guard |
| **Rule Compilation** | `0 ms – 2.5 s` | 2-Tier Hybrid: Global AST Cache (0 ms) + Batched Fast LLM (5s timeout) / Deterministic Parser + AST Validator |
| **Fact & Pipeline Execution** | `< 3 ms` | Single-threaded in-memory ledger (Zero DB I/O) + sliding-window `[t - W, t]` |

---

## 2. High-Security API Design Controls

* **Transport & Headers:** TLS 1.3 HTTPS termination + Helmet headers (HSTS, CSP, XSS protection).
* **DoS & Memory Safety:** Strict `256 KB` payload size cap and 10-minute inactivity TTL session eviction (never pruned immediately on `SESSION_END` so late duplicates and `409 STALE_SEQ` checks still succeed).
* **Prototype Pollution Defense:** Fastify `onProtoPoisoning: 'remove'` and `onConstructorPoisoning: 'remove'`.
* **Zero Code Execution (`eval`-free):** Spoken English rules compile into a pure JSON AST evaluated by a strict-typed interpreter.
* **Prompt-Injection Immunity:** Free-text fields (`memo`, `counterparty.name`) are treated strictly as inert data strings—never executed or sent to an LLM.
* **Strict Validation & Idempotency:** Rejects invalid inputs with exact `400` codes (`MALFORMED_JSON`, `MISSING_FIELD`, `INVALID_FIELD`, `UNKNOWN_TYPE`, `UNKNOWN_SESSION`, `UNKNOWN_ACCOUNT`) before sequencing, and enforces `409 PAYLOAD_MISMATCH` / `409 STALE_SEQ` inside the per-session sequencer.

---

## 3. System Architecture Diagram

![Night Watch System Architecture](./SYSTEM_DESIGN.svg)

---

## 4. Project Structure

```text
night-watch/
├── src/
│   ├── index.js                 # Fastify Gateway (Helmet, 256KB limit, 7.5s hard timeout)
│   ├── validation/
│   │   └── validator.js         # Strict schema, enum, type & timestamp checks (400)
│   ├── session/
│   │   └── sequencer.js         # O(1) Idempotency, 1500ms OOO Promise Buffer, 409 checks
│   ├── compiler/
│   │   ├── keywords.js          # Complete Keyword Table registry
│   │   └── ruleCompiler.js      # Deterministic English -> JSON AST parser (422 on fail)
│   ├── engine/
│   │   ├── factEngine.js        # Built-in facts & [t - W, t] sliding-window features
│   │   ├── ruleEvaluator.js     # Strict-type AST evaluator (all/any/not/ops)
│   │   └── pipeline.js          # 7-step Bank Mechanics & atomic in-memory ledger
│   └── utils/
│       └── time.js              # Dhaka (UTC+06:00) hour & calendar day math
├── test/
│   └── replayNight0.js          # Local test harness for Night_Watch_Night_0.json
└── package.json
```

---

## 5. API Contract

| Method | Endpoint | Response |
| :--- | :--- | :--- |
| `GET` | `/health` | `200 {"status": "ok"}` |
| `POST` | `/decide` | `200` Decision JSON, `400` Validation Error, `409` Sequence/Payload Conflict, or `422` Compilation Failure |