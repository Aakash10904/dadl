/**
 * database.js — SQLite setup, schema initialization, and query helpers.
 * Uses better-sqlite3 for synchronous, fast SQLite access.
 */

const Database = require("better-sqlite3");
const path = require("path");
const crypto = require("crypto");

const DB_PATH = process.env.DB_PATH || path.join(__dirname, "..", "data", "dadl.sqlite");

let db;

/**
 * Initialize the database connection and create tables if they don't exist.
 * @returns {Database} The better-sqlite3 database instance.
 */
function initDatabase() {
  db = new Database(DB_PATH);

  // Enable WAL mode for better concurrent read performance
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");

  // Create tables
  db.exec(`
    -- Audit log entries with hash chain
    CREATE TABLE IF NOT EXISTS logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL DEFAULT 'anonymous',
      endpoint TEXT NOT NULL,
      method TEXT NOT NULL,
      ip TEXT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      response_status INTEGER,
      request_body TEXT,
      prev_hash TEXT,
      curr_hash TEXT NOT NULL,
      flagged INTEGER DEFAULT 0
    );

    -- API key actors
    CREATE TABLE IF NOT EXISTS actors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key_id TEXT NOT NULL UNIQUE,
      key_hash TEXT NOT NULL,
      is_blocked INTEGER DEFAULT 0,
      violations INTEGER DEFAULT 0,
      risk_score REAL DEFAULT 0.0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Blockchain anchors
    CREATE TABLE IF NOT EXISTS anchors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      log_id INTEGER,
      curr_hash TEXT NOT NULL,
      tx_hash TEXT,
      block_number INTEGER,
      chain TEXT DEFAULT 'sepolia',
      status TEXT DEFAULT 'pending',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (log_id) REFERENCES logs(id)
    );

    -- Staking intents
    CREATE TABLE IF NOT EXISTS intents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      actor TEXT NOT NULL,
      amount REAL NOT NULL,
      validator TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      reason TEXT,
      unsigned_tx TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Indexes for common queries
    CREATE INDEX IF NOT EXISTS idx_logs_actor ON logs(actor);
    CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_logs_flagged ON logs(flagged);
    CREATE INDEX IF NOT EXISTS idx_actors_key_id ON actors(key_id);
  `);

  return db;
}

/**
 * Get the database instance (initialize if needed).
 */
function getDb() {
  if (!db) {
    initDatabase();
  }
  return db;
}

// ----- Log Queries -----

/**
 * Insert a new log entry with hash chaining.
 * @param {Object} entry - The log entry data.
 * @returns {Object} The inserted log entry with id and hash.
 */
function insertLog(entry) {
  const d = getDb();

  // Get the previous hash (from the last log entry)
  const lastLog = d.prepare("SELECT curr_hash FROM logs ORDER BY id DESC LIMIT 1").get();
  const prevHash = lastLog ? lastLog.curr_hash : "GENESIS";

  // Compute the current hash: SHA256(prev_hash + concatenated log data)
  const logData = [
    prevHash,
    entry.actor || "anonymous",
    entry.endpoint,
    entry.method,
    entry.ip || "",
    entry.timestamp || new Date().toISOString(),
    String(entry.response_status || 0),
    entry.request_body || "",
  ].join("|");

  const currHash = crypto.createHash("sha256").update(logData).digest("hex");

  const stmt = d.prepare(`
    INSERT INTO logs (actor, endpoint, method, ip, timestamp, response_status, request_body, prev_hash, curr_hash, flagged)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const result = stmt.run(
    entry.actor || "anonymous",
    entry.endpoint,
    entry.method,
    entry.ip || null,
    entry.timestamp || new Date().toISOString(),
    entry.response_status || 0,
    entry.request_body || null,
    prevHash,
    currHash,
    entry.flagged || 0
  );

  return { id: result.lastInsertRowid, currHash, prevHash };
}

/**
 * Get logs with optional filters.
 */
function getLogs({ actor, limit = 50, offset = 0, flaggedOnly = false } = {}) {
  const d = getDb();
  let query = "SELECT * FROM logs WHERE 1=1";
  const params = [];

  if (actor) {
    query += " AND actor = ?";
    params.push(actor);
  }
  if (flaggedOnly) {
    query += " AND flagged = 1";
  }

  query += " ORDER BY id DESC LIMIT ? OFFSET ?";
  params.push(limit, offset);

  return d.prepare(query).all(...params);
}

/**
 * Get a single log by ID.
 */
function getLogById(id) {
  return getDb().prepare("SELECT * FROM logs WHERE id = ?").get(id);
}

/**
 * Count total logs.
 */
function getLogCount() {
  return getDb().prepare("SELECT COUNT(*) as count FROM logs").get().count;
}

/**
 * Get logs in order for verification (from genesis or a given anchor point).
 */
function getLogsFromId(startId, endId) {
  return getDb()
    .prepare("SELECT * FROM logs WHERE id >= ? AND id <= ? ORDER BY id ASC")
    .all(startId, endId);
}

// ----- Actor Queries -----

/**
 * Insert or update an actor.
 */
function upsertActor(keyId, keyHash) {
  const d = getDb();
  const existing = d.prepare("SELECT * FROM actors WHERE key_id = ?").get(keyId);
  if (existing) return existing;

  d.prepare("INSERT INTO actors (key_id, key_hash) VALUES (?, ?)").run(keyId, keyHash);
  return d.prepare("SELECT * FROM actors WHERE key_id = ?").get(keyId);
}

/**
 * Get actor by key ID.
 */
function getActor(keyId) {
  return getDb().prepare("SELECT * FROM actors WHERE key_id = ?").get(keyId);
}

/**
 * Block an actor.
 */
function blockActor(keyId) {
  getDb().prepare("UPDATE actors SET is_blocked = 1 WHERE key_id = ?").run(keyId);
}

/**
 * Increment violations for an actor and auto-block if threshold exceeded.
 */
function incrementViolations(keyId) {
  const d = getDb();
  d.prepare("UPDATE actors SET violations = violations + 1 WHERE key_id = ?").run(keyId);

  const threshold = parseInt(process.env.AUTO_BLOCK_THRESHOLD || "5", 10);
  const actor = d.prepare("SELECT * FROM actors WHERE key_id = ?").get(keyId);

  if (actor && actor.violations >= threshold) {
    blockActor(keyId);
    return { blocked: true, violations: actor.violations };
  }
  return { blocked: false, violations: actor ? actor.violations : 0 };
}

/**
 * Get all actors.
 */
function getAllActors() {
  return getDb().prepare("SELECT id, key_id, is_blocked, violations, risk_score, created_at FROM actors").all();
}

/**
 * Get flagged actors (blocked or with violations).
 */
function getFlaggedActors() {
  return getDb()
    .prepare("SELECT id, key_id, is_blocked, violations, risk_score, created_at FROM actors WHERE is_blocked = 1 OR violations > 0 ORDER BY violations DESC")
    .all();
}

// ----- Anchor Queries -----

/**
 * Insert a pending anchor record.
 */
function insertAnchor(logId, currHash) {
  const d = getDb();
  const result = d.prepare("INSERT INTO anchors (log_id, curr_hash) VALUES (?, ?)").run(logId, currHash);
  return result.lastInsertRowid;
}

/**
 * Update anchor with transaction details.
 */
function updateAnchor(anchorId, txHash, blockNumber, status = "confirmed") {
  getDb()
    .prepare("UPDATE anchors SET tx_hash = ?, block_number = ?, status = ? WHERE id = ?")
    .run(txHash, blockNumber, status, anchorId);
}

/**
 * Get the latest confirmed anchor.
 */
function getLatestAnchor() {
  return getDb()
    .prepare("SELECT * FROM anchors WHERE status = 'confirmed' ORDER BY id DESC LIMIT 1")
    .get();
}

/**
 * Get all anchors.
 */
function getAllAnchors() {
  return getDb().prepare("SELECT * FROM anchors ORDER BY id DESC LIMIT 50").all();
}

/**
 * Get anchor count.
 */
function getAnchorCount() {
  return getDb().prepare("SELECT COUNT(*) as count FROM anchors").get().count;
}

// ----- Intent Queries -----

/**
 * Insert a staking intent.
 */
function insertIntent(actor, amount, validator, status, reason, unsignedTx) {
  const d = getDb();
  const result = d.prepare(
    "INSERT INTO intents (actor, amount, validator, status, reason, unsigned_tx) VALUES (?, ?, ?, ?, ?, ?)"
  ).run(actor, amount, validator, status, reason, unsignedTx ? JSON.stringify(unsignedTx) : null);
  return result.lastInsertRowid;
}

// ----- Stats -----

/**
 * Get system statistics.
 */
function getStats() {
  const d = getDb();
  const totalLogs = d.prepare("SELECT COUNT(*) as count FROM logs").get().count;
  const flaggedLogs = d.prepare("SELECT COUNT(*) as count FROM logs WHERE flagged = 1").get().count;
  const totalActors = d.prepare("SELECT COUNT(*) as count FROM actors").get().count;
  const blockedActors = d.prepare("SELECT COUNT(*) as count FROM actors WHERE is_blocked = 1").get().count;
  const totalAnchors = d.prepare("SELECT COUNT(*) as count FROM anchors").get().count;
  const confirmedAnchors = d.prepare("SELECT COUNT(*) as count FROM anchors WHERE status = 'confirmed'").get().count;
  const latestAnchor = getLatestAnchor();

  return {
    totalLogs,
    flaggedLogs,
    totalActors,
    blockedActors,
    totalAnchors,
    confirmedAnchors,
    latestAnchor: latestAnchor || null,
  };
}

/**
 * Get request counts grouped by minute (last 30 minutes) for dashboard chart.
 */
function getRequestRateHistory() {
  return getDb()
    .prepare(`
      SELECT
        strftime('%Y-%m-%d %H:%M', timestamp) as minute,
        COUNT(*) as count,
        SUM(CASE WHEN flagged = 1 THEN 1 ELSE 0 END) as flagged_count
      FROM logs
      WHERE timestamp >= datetime('now', '-30 minutes')
      GROUP BY minute
      ORDER BY minute ASC
    `)
    .all();
}

module.exports = {
  initDatabase,
  getDb,
  insertLog,
  getLogs,
  getLogById,
  getLogCount,
  getLogsFromId,
  upsertActor,
  getActor,
  blockActor,
  incrementViolations,
  getAllActors,
  getFlaggedActors,
  insertAnchor,
  updateAnchor,
  getLatestAnchor,
  getAllAnchors,
  getAnchorCount,
  insertIntent,
  getStats,
  getRequestRateHistory,
};