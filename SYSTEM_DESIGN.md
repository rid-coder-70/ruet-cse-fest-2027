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

## 3. System Architecture Diagram (Mermaid)

```mermaid
---
title: NIGHT WATCH: HIGH-SECURITY & ULTRA-FAST (<8s) NODE.JS ARCHITECTURE
config:
  look: handDrawn
  theme: base
  themeVariables:
    fontFamily: "Virgil, Comic Sans MS, cursive, sans-serif"
    primaryColor: "#ffffff"
    primaryBorderColor: "#333333"
    lineColor: "#333333"
---
flowchart LR
    %% Styling matching Excalidraw pastel palette
    classDef banner fill:#d8f5c8,stroke:#5c940d,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef security fill:#e7f5ff,stroke:#339af0,stroke-width:2px,color:#1a1a1a,rx:10,ry:10
    classDef container fill:#ffffff,stroke:#343a40,stroke-width:2px,color:#1a1a1a,rx:10,ry:10
    classDef subbox fill:#f8f9fa,stroke:#495057,stroke-width:1.5px,color:#1a1a1a,rx:6,ry:6
    classDef stepYellow fill:#fff3bf,stroke:#495057,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef stepPink fill:#ffe3e3,stroke:#495057,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef stepGreen fill:#e6fcf5,stroke:#495057,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef stepPurple fill:#f3f0ff,stroke:#495057,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef stepBlue fill:#e7f5ff,stroke:#495057,stroke-width:2px,color:#1a1a1a,rx:8,ry:8
    classDef ledgerBox fill:#f3f0ff,stroke:#495057,stroke-width:1.5px,color:#1a1a1a,rx:6,ry:6
    classDef errBox fill:#ffc9c9,stroke:#c92a2a,stroke-width:1.5px,color:#1a1a1a,rx:6,ry:6
    classDef note fill:none,stroke:none,color:#1a1a1a
    classDef jsonBox fill:#ffffff,stroke:#343a40,stroke-width:1.5px,color:#1a1a1a,text-align:left

    %% Top Latency Budget Banner
    SLA[" LATENCY BUDGET: < 8s HARD SLA | Parse < 2ms | OOO Buffer ≤ 1500ms | Rule AST Cache < 1ms | Pipeline < 3ms | Total ~5ms (Normal) / ~1.5s (OOO) "]:::banner

    %% Client
    Client["Browser / Grader"]:::subbox

    %% Left Column: High-Security API Layer
    subgraph Gateway[ HIGH-SECURITY API LAYER (Fastify)"]
        direction TB
        SecList["• TLS 1.3 HTTPS<br/>• Helmet Headers (HSTS, CSP, XSS)<br/>• 256KB Strict Body Limit<br/>• Prototype Pollution Guard<br/>• Strict Schema Validation (400)<br/>• Memo Sanitization (No Prompt Injection)<br/>• Zero eval() / Safe Sandbox<br/>• Idempotency Check (409)"]:::note
        ValDup["✓ Validation &<br/>Duplicate Check"]:::note
        CacheRes["⇄ Cached Response<br/>(409 PAYLOAD_MISMATCH /<br/>200 IDEMPOTENT)"]:::note
        SecList --> ValDup --> CacheRes
    end
    class Gateway security

    %% Middle Column: Sequencer, Rule Compiler, Fact Engine
    subgraph MiddleCol[" "]
        direction TB

        subgraph Sequencer["ASYNC SEQUENCER & OOO BUFFER (1500ms Gap Timer + 7.5s Hard Guard)"]
            direction TB
            SeqTitle["Sequence Controller (OOO Handler)"]:::note
            subgraph SeqRules[" "]
                direction LR
                S_Eq["seq === expectedSeq"]:::stepYellow --> S_EqOut["Process immediately!"]:::note
                S_Gt["seq > expectedSeq"]:::stepYellow --> S_GtOut["Park in Promise Buffer & start 1500ms Timer<br/>(gap_timeout_ms: 1500ms)"]:::note
                S_St["Stale / Delayed?"]:::stepYellow --> S_StOut["409 STALE_SEQ"]:::note
            end
            subgraph SeqFlow[" "]
                direction LR
                F1["Seq 1"]:::subbox --> F2["Seq 2"]:::subbox --> F4["Seq 4 (Buffered)"]:::subbox --> F3["Seq 3 arrives"]:::subbox --> Flush["Flush 3, then 4!"]:::note
            end
            SeqTitle ~~~ SeqRules ~~~ SeqFlow
        end
        class Sequencer container

        subgraph Compiler["HYBRID RULE COMPILER (L1 AST Cache + Fast LLM / Deterministic Parser, 422 on Fail)"]
            direction TB
            CompTitle["2-Tier Rule Compiler (Cache -> LLM / Parser -> AST Guard)"]:::note
            RuleTxt["RULES_UPDATE / SESSION_START english text<br/>'If SIM swapped <= 60m<br/>AND transfer to new payee...'"]:::note
            subgraph CompPipe[" "]
                direction LR
                Tok["Tokenizer"]:::subbox --> AST["Rule AST<br/>Compiler"]:::subbox --> Sort["Priority &<br/>ID Sorter"]:::subbox
                ASTBox["{<br/>  id,<br/>  when: { all: [...] },<br/>  then: {<br/>    decision: 'DECLINE',<br/>    reason: 'ACCOUNT_TAKEOVER',<br/>    freeze: true },<br/>  stop: true<br/>}"]:::jsonBox
                Sort --> ASTBox
            end
            CompErr["422 COMPILATION_FAILED"]:::errBox
            CompTitle ~~~ RuleTxt ~~~ CompPipe
            Sort --> CompErr
        end
        class Compiler container

        subgraph FactEngine["O(1) INDEXED FACT & SLIDING WINDOW ENGINE ([t - W, t])"]
            direction LR
            EF[" Event Fields"]:::note
            BF[" Built-in Facts<br/>account.balance<br/>txn.hour<br/>txn.geo_is_home<br/>counterparty.is_new"]:::note
            SW[" Sliding-window Features<br/>f.failed_logins_45m<br/>f.mins_since_sim_swap<br/>f.out_count_10m<br/>f.card_max_30m<br/>f.out_sum_30m"]:::note
            Win[" [t - W, t]"]:::note
            EF ~~~ BF ~~~ SW ~~~ Win
        end
        class FactEngine container
    end

    %% Right-Middle Column: 7-Step Bank Mechanics Pipeline
    subgraph Pipeline["7-STEP BANK MECHANICS PIPELINE (DECISION ENGINE)"]
        direction TB
        S1["Step 1:<br/>MONEY IN?<br/>(SALARY / REMITTANCE)"]:::stepYellow
        S2["Step 2:<br/>FROZEN ACCOUNT?"]:::stepPink
        S3["Step 3:<br/>INSUFFICIENT FUNDS?"]:::stepPink
        S4["Step 4:<br/>RULE EVALUATION"]:::stepGreen
        S5["Step 5:<br/>HOLD CAPACITY<br/>CHECK"]:::stepPurple
        S6["Step 6:<br/>FREEZE ACTION"]:::stepBlue
        S7["Step 7:<br/>LEDGER APPLY<br/>& STORE"]:::stepGreen

        O1["APPROVE directly"]:::note
        O2["DECLINE<br/>(ACCOUNT_FROZEN)"]:::note
        O3["DECLINE<br/>(INSUFFICIENT_FUNDS)"]:::note
        O4["Evaluate compiled rules<br/>• decision,<br/>• reason_codes,<br/>• matched_rules"]:::note
        O5["Decision is HOLD & hourly<br/>capacity reached?<br/>Overrides to APPROVE<br/>(HOLD_CAPACITY_EXCEEDED)"]:::note
        O6["Match freeze rule?<br/>• actions:<br/>[{ type: 'FREEZE',<br/>account_id }]"]:::note
        O7["Update balance_after,<br/>save to history,<br/>respond HTTP 200"]:::note

        S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7
        S1 --> O1
        S2 --> O2
        S3 --> O3
        S4 --> O4
        S5 --> O5
        S6 --> O6
        S7 --> O7
    end
    class Pipeline container

    %% Rightmost Column: In-Memory Ledger & Output Schema
    subgraph RightCol[" "]
        direction TB

        subgraph Ledger["SINGLE-THREADED IN-MEMORY LEDGER (Zero DB Overhead)"]
            direction TB
            MapHdr["Map&lt;session_id, SessionState&gt;"]:::note
            L1["Accounts Map:<br/>account_id → { balance, frozen }"]:::ledgerBox
            L2["Holds Map:<br/>seq → { amount,<br/>status: OPEN|CAPTURED|RELEASED }"]:::ledgerBox
            L3["Hold counts by hour<br/>(Dhaka Time UTC+06:00)"]:::ledgerBox
            L4["Confirmed Fraud Payees Set"]:::ledgerBox
            L5["History Array (seq order)"]:::ledgerBox
            L6["Processed Requests Map<br/>(Idempotency)"]:::ledgerBox
            MapHdr ~~~ L1 ~~~ L2 ~~~ L3 ~~~ L4 ~~~ L5 ~~~ L6
        end
        class Ledger container

        subgraph Output["OUTPUT RESPONSE SCHEMA (HTTP 200)"]
            direction TB
            OutJSON["{<br/>  'decision': 'HOLD',<br/>  'reason_codes': ['ACCOUNT_TAKEOVER'],<br/>  'matched_rules': ['R-ATO-03'],<br/>  'actions': [],<br/>  'balance_after': 65000,<br/>  'facts': { ... },<br/>  'explanation': '...'<br/>}"]:::jsonBox
        end
        class Output note
    end

    %% Main Flow Arrows
    Client -->|"POST /decide"| Gateway
    Client -->|"GET /health"| Gateway

    Gateway --> Sequencer
    Gateway --> Compiler
    Gateway --> FactEngine

    Sequencer --> S1
    Compiler --> S4
    FactEngine --> S4

    Pipeline --> Ledger
    Pipeline --> Output

    %% Invisible styling for layout wrappers
    style MiddleCol fill:none,stroke:none
    style RightCol fill:none,stroke:none
    style SeqRules fill:none,stroke:none
    style SeqFlow fill:none,stroke:none
    style CompPipe fill:none,stroke:none
```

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