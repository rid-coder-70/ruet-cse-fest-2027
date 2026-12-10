# Night Watch — Real-Time Fraud Rule Engine & Banking Ledger API

**RUET CSE Fest 2K27 AI Hackathon — Mission 01 (Online Preliminary)**

- **Live Base URL:** https://ruet-cse-fest-2027-production.up.railway.app
- **Health Check:** https://ruet-cse-fest-2027-production.up.railway.app/health
- **Decision Endpoint:** `POST https://ruet-cse-fest-2027-production.up.railway.app/decide`

A high-security, ultra-fast (`< 8s` SLA, `~1–5 ms` normal latency) **Node.js (Fastify)** REST API that compiles spoken-English fraud rules into pure JSON ASTs, maintains an isolated single-threaded in-memory banking ledger, and handles out-of-order waves, duplicates, and rush-hour concurrency.

---

## 1. Endpoints

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/health` | Returns `200 {"status":"ok"}` immediately for grader readiness checks. |
| `POST` | `/decide` | Processes one banking event and returns `200` decision JSON, `400` validation error, `409` sequence/payload conflict, or `422` compilation failure. |

---

## 2. Setting Up the Gemini API (Recommended for Hidden Nights)

The rule compiler uses a **2-Tier Hybrid Architecture**:
1. **L1 Global Rule-Text Cache (`0 ms`):** Reuses compiled ASTs for identical rule texts across nights.
2. **Batched Fast LLM (`~1–2s`, hard-capped at `5.5s`):** Compiles unseen English rules from `SESSION_START` / `RULES_UPDATE` using the full Keyword Table + §1.7 conventions + strict AST whitelist validator (with deterministic fallback).

### How to get & configure your Gemini API key:
1. Go to [Google AI Studio](https://aistudio.google.com/apikey) and create an API key.
2. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
3. Edit `.env` and paste your key:
   ```env
   PORT=3000
   HOST=0.0.0.0
   LLM_PROVIDER=gemini
   GEMINI_API_KEY=AIzaSyYourRealKeyHere
   GEMINI_MODEL=gemini-3.5-flash-lite
   COMPILER_TIMEOUT_MS=5500
   ```
   *(Optional: You can also use OpenAI or Groq by setting `LLM_PROVIDER=openai`, `OPENAI_API_KEY=...`, `OPENAI_BASE_URL=...`, `OPENAI_MODEL=...`.)*

---

## 3. Running Locally & Testing All APIs

### Install dependencies
```powershell
npm install
```

### Run all automated test suites
```powershell
# 1. Replay Night_Watch_Night_0.json (exact field-by-field + OOO wave [4, 3])
node test/replayNight0.js

# 2. Edge cases (400 validation, OOO gap timeout, STALE_SEQ, rush-hour 30x concurrency, freeze, verdicts)
node test/edgeCases.test.js

# 3. Hidden-case spec audit (strict types, missing facts, Unicode NFC Bangla, [t-W, t] boundaries, isolation)
node test/hiddenCases.test.js
```

### Start the live server
```powershell
npm start
```

### Manual API Testing (PowerShell)

**1. Check `/health`:**
```powershell
Invoke-RestMethod -Uri "http://localhost:3000/health" -Method GET
```

**2. Send `SESSION_START` to `/decide`:**
```powershell
$body = @{
  session_id = "S-DEMO"
  seq = 1
  type = "SESSION_START"
  ts = "2026-12-10T22:00:00+06:00"
  received_at = "2026-12-10T22:00:00+06:00"
  config = @{
    night_start = "2026-12-10T22:00:00+06:00"
    night_end = "2026-12-11T04:00:00+06:00"
    hold_capacity_per_hour = 5
    gap_timeout_ms = 1500
    accounts = @(@{ account_id = "A-1"; customer_id = "C-1"; balance = 50000 })
    rules = @{
      version = "R-1"
      default = @{ decision = "APPROVE"; reason = "NONE" }
      rules = @()
    }
  }
} | ConvertTo-Json -Depth 10

Invoke-RestMethod -Uri "http://localhost:3000/decide" -Method POST -ContentType "application/json" -Body $body
```

**3. Verify `400 MALFORMED_JSON`:**
```powershell
curl.exe -i -X POST http://localhost:3000/decide -H "Content-Type: application/json" -d "{bad json"
```

---

## 4. Deployment Checklist (48-Hour Evaluation Window)

- Deploy as a **single Node.js process** (`node src/index.js`, **1 instance / 1 worker only** so in-memory session state is never split across processes).
- Set `GEMINI_API_KEY`, `LLM_PROVIDER=gemini`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `COMPILER_TIMEOUT_MS=5500` in your hosting provider's environment variables (Render, Railway, Fly.io, or VPS).
- Verify your public HTTPS URL returns `200 {"status":"ok"}` on `GET https://<your-domain>/health` before the 10:00 PM lock.
- Keep the service online continuously until **12 December, 10:00 PM BST**.

