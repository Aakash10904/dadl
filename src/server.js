/**
 * server.js — mini-DADL Express application.
 * Adds POST /upload and GET /verify?hash= for blockchain document hashing.
 */

"use strict";

require("dotenv").config();

const express = require("express");
const path    = require("path");
const crypto  = require("crypto");
const multer  = require("multer");
const bcrypt  = require("bcrypt");

const db = require("./database");
const { requestLogger, verifyLogIntegrity } = require("./logger");
const { rateLimiter, getRateLimitStats }    = require("./rate-limiter");
const {
  initBlockchain,
  anchorHash,
  verifyOnChain,
  storeDocumentHash,
  verifyDocumentHash,
  getBlockchainStatus,
} = require("./blockchain");
const { validateStakeIntent, validateStakeSubmission } = require("./validator");

const app  = express();
const PORT = parseInt(process.env.PORT || "3000", 10);
const HOST = process.env.HOST || "0.0.0.0";

// multer: store uploaded files in memory (max 10 MB)
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

// ── Global metrics ────────────────────────────────────────────────────────────
global.metrics = {
  totalRequests: 0,
  totalErrors:   0,
  totalFlagged:  0,
  rateLimitHits: 0,
  totalAnchors:  0,
  startTime:     Date.now(),
};

// ── Bootstrap ─────────────────────────────────────────────────────────────────
console.log("[Server] Initializing database…");
db.initDatabase();

console.log("[Server] Initializing blockchain…");
const blockchainReady = initBlockchain();

// ── Core middleware ───────────────────────────────────────────────────────────
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));
app.set("trust proxy", true);

// CORS
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-api-key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

// Logging + rate-limiting only on /api routes
app.use("/api", rateLimiter, requestLogger);

// Static dashboard
app.use("/dashboard", express.static(path.join(__dirname, "public")));

// ── API-key auth ──────────────────────────────────────────────────────────────
function requireApiKey(req, res, next) {
  const apiKey = req.headers["x-api-key"];
  if (!apiKey) {
    return res.status(401).json({ error: "Unauthorized", message: "x-api-key header required" });
  }
  const actor = db.getActor(apiKey);
  if (!actor || !bcrypt.compareSync(apiKey, actor.key_hash)) {
    return res.status(401).json({ error: "Unauthorized", message: "Invalid API key" });
  }
  req.actor      = actor;
  req.actorKeyId = actor.key_id;
  next();
}

// ════════════════════════════════════════════════════════════════════════════
// DOCUMENT HASH ENDPOINTS  (POST /upload  |  GET /verify)
// ════════════════════════════════════════════════════════════════════════════

/**
 * POST /upload
 * Accept a file (multipart) OR JSON body { content: "<text>" }
 * → compute SHA-256 → storeHash on blockchain → return hash + tx info
 *
 * curl examples:
 *   curl -F "document=@./myfile.pdf"   http://localhost:3000/upload
 *   curl -X POST -H "Content-Type: application/json" \
 *        -d '{"content":"hello world"}' http://localhost:3000/upload
 */
app.post("/upload", upload.single("document"), async (req, res) => {
  try {
    let content;

    if (req.file) {
      // multipart file upload
      content = req.file.buffer;
    } else if (req.body && req.body.content) {
      // JSON body with text/base64 content
      content = Buffer.from(req.body.content, "utf-8");
    } else {
      return res.status(400).json({
        error:   "Bad Request",
        message: "Send a file via multipart/form-data (field: 'document') or JSON body { content: '...' }",
      });
    }

    // SHA-256 of the raw file bytes
    const hash = crypto.createHash("sha256").update(content).digest("hex");

    // Store on blockchain
    const blockchainResult = await storeDocumentHash(hash);

    return res.status(200).json({
      success:    true,
      hash,
      sizeBytes:  content.length,
      filename:   req.file ? req.file.originalname : undefined,
      blockchain: blockchainResult,
    });
  } catch (err) {
    console.error("[Upload] Error:", err.message);
    return res.status(500).json({ error: "Internal Server Error", message: err.message });
  }
});

/**
 * GET /verify?hash=<64-char-hex>
 * Check whether the given SHA-256 hash was previously stored on-chain.
 *
 * curl example:
 *   curl "http://localhost:3000/verify?hash=<hash>"
 */
app.get("/verify", async (req, res) => {
  const { hash } = req.query;

  if (!hash) {
    return res.status(400).json({ error: "Bad Request", message: "Query param 'hash' is required" });
  }

  // Normalise: strip 0x prefix, lowercase
  const cleanHash = hash.startsWith("0x") ? hash.slice(2).toLowerCase() : hash.toLowerCase();

  if (!/^[0-9a-f]{64}$/.test(cleanHash)) {
    return res.status(400).json({ error: "Bad Request", message: "hash must be a 64-char hex string (SHA-256)" });
  }

  const result = await verifyDocumentHash(cleanHash);
  return res.status(200).json(result);
});

// ════════════════════════════════════════════════════════════════════════════
// EXISTING API ROUTES
// ════════════════════════════════════════════════════════════════════════════

app.post("/api/stake/intent", requireApiKey, (req, res) => {
  const { amount, validator } = req.body;
  if (amount === undefined || !validator) {
    return res.status(400).json({ error: "Bad Request", message: "Body must include 'amount' and 'validator'" });
  }
  const result = validateStakeIntent(req.actorKeyId, { amount, validator });
  return res.status(result.valid ? 200 : 422).json(result);
});

app.post("/api/stake/submit", requireApiKey, (req, res) => {
  const result = validateStakeSubmission(req.actorKeyId, req.body);
  return res.status(result.valid ? 200 : 422).json(result);
});

app.get("/api/balance/:address", (req, res) => {
  const { address } = req.params;
  const mockBalance = (parseInt(address.slice(-4), 16) || 1000) / 100;
  res.json({ address, balance: mockBalance.toFixed(4), currency: "ETH", network: "local", timestamp: new Date().toISOString() });
});

app.get("/api/logs", requireApiKey, (req, res) => {
  const { actor, limit, offset, flagged } = req.query;
  const logs = db.getLogs({
    actor:       actor || undefined,
    limit:       parseInt(limit  || "50", 10),
    offset:      parseInt(offset || "0",  10),
    flaggedOnly: flagged === "true",
  });
  res.json({ count: logs.length, logs });
});

app.get("/api/verify/:id", (req, res) => {
  const logId = parseInt(req.params.id, 10);
  if (isNaN(logId)) return res.status(400).json({ error: "Invalid log ID" });
  res.json(verifyLogIntegrity(logId));
});

app.get("/api/anchors", (req, res) => {
  const anchors = db.getAllAnchors();
  res.json({ count: anchors.length, anchors });
});

app.get("/api/stats", (req, res) => {
  const stats        = db.getStats();
  const rateHistory  = db.getRequestRateHistory();
  const flaggedActors = db.getFlaggedActors();
  res.json({
    ...stats,
    rateHistory,
    flaggedActors,
    uptime:  Math.floor((Date.now() - global.metrics.startTime) / 1000),
    metrics: global.metrics,
  });
});

app.get("/api/blockchain/status", async (req, res) => {
  const status = await getBlockchainStatus();
  res.json(status);
});

// ── Prometheus metrics ────────────────────────────────────────────────────────
app.get("/metrics", (req, res) => {
  const stats  = db.getStats();
  const uptime = Math.floor((Date.now() - global.metrics.startTime) / 1000);
  const lines  = [
    `dadl_requests_total ${global.metrics.totalRequests}`,
    `dadl_errors_total ${global.metrics.totalErrors}`,
    `dadl_flagged_total ${global.metrics.totalFlagged}`,
    `dadl_logs_total ${stats.totalLogs}`,
    `dadl_anchors_total ${stats.totalAnchors}`,
    `dadl_anchors_confirmed ${stats.confirmedAnchors}`,
    `dadl_actors_total ${stats.totalActors}`,
    `dadl_uptime_seconds ${uptime}`,
  ];
  res.setHeader("Content-Type", "text/plain; version=0.0.4");
  res.send(lines.join("\n") + "\n");
});

// ── Dashboard + health ────────────────────────────────────────────────────────
app.get("/dashboard", (req, res) => res.redirect("/dashboard/index.html"));
app.get("/health", (req, res) => res.json({ status: "ok", timestamp: new Date().toISOString(), blockchainReady }));

// ── 404 / error handlers ──────────────────────────────────────────────────────
app.use((req, res) => res.status(404).json({ error: "Not Found" }));
app.use((err, req, res, _next) => {
  console.error("[Server] Error:", err.message);
  res.status(500).json({ error: "Internal Server Error" });
});

// ── Background anchor worker ───────────────────────────────────────────────────
let anchorInProgress = false;

async function performAnchor(logId, hash) {
  if (anchorInProgress) return;
  anchorInProgress = true;
  try {
    const result = await anchorHash(logId, hash);
    console.log(`[Anchor] Log #${logId} → ${result.status}`);
  } catch (err) {
    console.error("[Anchor] Error:", err.message);
  } finally {
    anchorInProgress = false;
  }
}

global.anchorCallback = (logId, hash) => { performAnchor(logId, hash); };

const anchorIntervalMs = parseInt(process.env.ANCHOR_INTERVAL_MS || "3600000", 10);
setInterval(async () => {
  const logCount = db.getLogCount();
  if (logCount === 0) return;
  const latestLog   = db.getDb().prepare("SELECT id, curr_hash FROM logs ORDER BY id DESC LIMIT 1").get();
  if (!latestLog) return;
  const lastAnchor  = db.getLatestAnchor();
  if (lastAnchor && lastAnchor.log_id === latestLog.id) return;
  await performAnchor(latestLog.id, latestLog.curr_hash);
}, anchorIntervalMs);

// ── Start ─────────────────────────────────────────────────────────────────────
app.listen(PORT, HOST, () => {
  console.log(`\n${"═".repeat(48)}`);
  console.log(`  mini-DADL  →  http://${HOST}:${PORT}`);
  console.log(`  Dashboard  →  http://${HOST}:${PORT}/dashboard`);
  console.log(`  Upload     →  POST http://${HOST}:${PORT}/upload`);
  console.log(`  Verify     →  GET  http://${HOST}:${PORT}/verify?hash=`);
  console.log(`  Blockchain →  ${blockchainReady ? "✅ Connected" : "⚠️  Disabled (check .env)"}`);
  console.log(`${"═".repeat(48)}\n`);
});

module.exports = app;
