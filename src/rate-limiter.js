/**
 * rate-limiter.js — In-memory rate limiting using a Map.
 * Counters reset every window (default 60 seconds).
 * Also handles static blocklist and auto-blocking.
 */

const fs = require("fs");
const path = require("path");
const db = require("./database");

// In-memory rate limit counters: Map<actorKey, { count, windowStart }>
const counters = new Map();

// Load static blocklist from JSON file
let staticBlocklist = { keys: [], ips: [] };
const blocklistPath = path.join(__dirname, "..", "data", "blocklist.json");

function loadBlocklist() {
  try {
    if (fs.existsSync(blocklistPath)) {
      staticBlocklist = JSON.parse(fs.readFileSync(blocklistPath, "utf-8"));
      console.log(
        `[RateLimiter] Loaded blocklist: ${staticBlocklist.keys.length} keys, ${staticBlocklist.ips.length} IPs`
      );
    }
  } catch (err) {
    console.error("[RateLimiter] Failed to load blocklist:", err.message);
  }
}

// Load blocklist on startup
loadBlocklist();

// Periodically reset stale counters (every 5 minutes, clean old entries)
setInterval(() => {
  const now = Date.now();
  const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || "60000", 10);
  for (const [key, data] of counters) {
    if (now - data.windowStart > windowMs * 2) {
      counters.delete(key);
    }
  }
}, 300000);

/**
 * Rate limiting and blocking middleware.
 * Checks static blocklist, database blocklist, and rate limits.
 */
function rateLimiter(req, res, next) {
  const apiKey = req.headers["x-api-key"];
  const ip = req.ip || req.connection?.remoteAddress || "unknown";
  const actorKey = apiKey || `ip:${ip}`;

  // 1. Check static blocklist
  if (
    (apiKey && staticBlocklist.keys.includes(apiKey)) ||
    staticBlocklist.ips.includes(ip)
  ) {
    req.flagged = true;
    req.actorKeyId = actorKey;
    return res.status(403).json({
      error: "Forbidden",
      message: "Your access has been blocked.",
    });
  }

  // 2. Check database blocklist (for registered actors)
  if (apiKey) {
    const actor = db.getActor(apiKey);
    if (actor && actor.is_blocked) {
      req.flagged = true;
      req.actorKeyId = apiKey;
      return res.status(403).json({
        error: "Forbidden",
        message: "Your API key has been blocked due to abuse.",
      });
    }
  }

  // 3. Rate limiting
  const maxRequests = parseInt(process.env.RATE_LIMIT_MAX || "100", 10);
  const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS || "60000", 10);
  const now = Date.now();

  let counter = counters.get(actorKey);
  if (!counter || now - counter.windowStart > windowMs) {
    // Start a new window
    counter = { count: 0, windowStart: now };
    counters.set(actorKey, counter);
  }

  counter.count++;

  // Set rate limit headers
  res.setHeader("X-RateLimit-Limit", maxRequests);
  res.setHeader("X-RateLimit-Remaining", Math.max(0, maxRequests - counter.count));
  res.setHeader("X-RateLimit-Reset", Math.ceil((counter.windowStart + windowMs) / 1000));

  if (counter.count > maxRequests) {
    req.flagged = true;
    req.actorKeyId = actorKey;

    // Increment violations in database if this is a known actor
    if (apiKey) {
      const result = db.incrementViolations(apiKey);
      if (result.blocked) {
        console.log(`[RateLimiter] Auto-blocked actor: ${apiKey} (${result.violations} violations)`);
      }
    }

    // Update global metrics
    if (global.metrics) {
      global.metrics.rateLimitHits++;
    }

    return res.status(429).json({
      error: "Too Many Requests",
      message: `Rate limit exceeded. Max ${maxRequests} requests per ${windowMs / 1000}s.`,
      retryAfter: Math.ceil((counter.windowStart + windowMs - now) / 1000),
    });
  }

  req.actorKeyId = actorKey;
  next();
}

/**
 * Reload the blocklist from disk (useful after updates).
 */
function reloadBlocklist() {
  loadBlocklist();
}

/**
 * Get current rate limit stats (for metrics/dashboard).
 */
function getRateLimitStats() {
  const stats = [];
  for (const [key, data] of counters) {
    stats.push({ actor: key, count: data.count, windowStart: data.windowStart });
  }
  return stats;
}

module.exports = { rateLimiter, reloadBlocklist, getRateLimitStats };