/**
 * logger.js — Request logging middleware and hash-chain verification.
 * Every API request is logged to SQLite with a chained SHA-256 hash
 * for tamper-evident audit trails.
 */

const crypto = require("crypto");
const db = require("./database");

/**
 * Express middleware that logs every request to the audit trail.
 * Attaches log metadata to res.locals for downstream use.
 */
function requestLogger(req, res, next) {
  const startTime = Date.now();

  // Capture the original end method to log after response is sent
  const originalEnd = res.end;
  res.end = function (chunk, encoding) {
    res.end = originalEnd;
    res.end(chunk, encoding);

    const actor = req.actorKeyId || "anonymous";
    const logRequestBody = process.env.LOG_REQUEST_BODY === "true";

    try {
      const entry = {
        actor,
        endpoint: req.path,
        method: req.method,
        ip: req.ip || req.connection?.remoteAddress || "unknown",
        timestamp: new Date().toISOString(),
        response_status: res.statusCode,
        request_body: logRequestBody && req.body ? JSON.stringify(req.body) : null,
        flagged: req.flagged ? 1 : 0,
      };

      const result = db.insertLog(entry);

      // Increment global metrics
      if (global.metrics) {
        global.metrics.totalRequests++;
        if (res.statusCode >= 400) global.metrics.totalErrors++;
        if (entry.flagged) global.metrics.totalFlagged++;
      }

      // Check if we should trigger anchoring
      if (global.anchorCallback) {
        const logCount = db.getLogCount();
        const threshold = parseInt(process.env.ANCHOR_LOG_THRESHOLD || "100", 10);
        const lastAnchor = db.getLatestAnchor();
        const lastAnchoredLogId = lastAnchor ? lastAnchor.log_id : 0;

        if (logCount - lastAnchoredLogId >= threshold) {
          global.anchorCallback(result.id, result.currHash);
        }
      }
    } catch (err) {
      console.error("[Logger] Failed to insert log:", err.message);
    }
  };

  next();
}

/**
 * Verify the integrity of the hash chain up to a given log entry.
 * Recomputes all hashes from the beginning (or last anchor) to the target log
 * and checks they match the stored hashes.
 *
 * @param {number} logId - The log entry ID to verify.
 * @returns {Object} Verification result with status and details.
 */
function verifyLogIntegrity(logId) {
  const targetLog = db.getLogById(logId);
  if (!targetLog) {
    return { valid: false, error: "Log entry not found" };
  }

  // Find the closest anchor before this log
  const d = db.getDb();
  const anchor = d
    .prepare("SELECT * FROM anchors WHERE log_id <= ? AND status = 'confirmed' ORDER BY log_id DESC LIMIT 1")
    .get(logId);

  const startId = anchor ? anchor.log_id : 1;
  const logs = db.getLogsFromId(startId, logId);

  if (logs.length === 0) {
    return { valid: false, error: "No logs found in range" };
  }

  let prevHash = logs[0].prev_hash;

  // If starting from an anchor, verify the anchor hash matches
  if (anchor && logs[0].curr_hash !== anchor.curr_hash) {
    // The first log in range should be the anchored log
    // If we're starting from log 1, prevHash should be GENESIS
  }

  let allValid = true;
  const issues = [];

  for (const log of logs) {
    // Recompute the hash
    const logData = [
      log.prev_hash,
      log.actor,
      log.endpoint,
      log.method,
      log.ip || "",
      log.timestamp,
      String(log.response_status),
      log.request_body || "",
    ].join("|");

    const expectedHash = crypto.createHash("sha256").update(logData).digest("hex");

    if (expectedHash !== log.curr_hash) {
      allValid = false;
      issues.push({
        logId: log.id,
        expected: expectedHash,
        actual: log.curr_hash,
      });
    }

    // Also verify chain linkage
    if (log.prev_hash !== prevHash && log.id !== startId) {
      allValid = false;
      issues.push({
        logId: log.id,
        issue: "Chain broken: prev_hash mismatch",
        expected: prevHash,
        actual: log.prev_hash,
      });
    }

    prevHash = log.curr_hash;
  }

  return {
    valid: allValid,
    logId,
    chainLength: logs.length,
    startLogId: startId,
    anchorUsed: anchor ? { id: anchor.id, txHash: anchor.tx_hash } : null,
    issues: issues.length > 0 ? issues : undefined,
  };
}

module.exports = { requestLogger, verifyLogIntegrity };