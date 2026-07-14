#!/usr/bin/env node

/**
 * load-test.js — Simple load test for mini-DADL.
 * Sends various requests to test rate limiting, logging, and abuse detection.
 *
 * Usage:
 *   node scripts/load-test.js [--requests 200] [--concurrency 10]
 */

const http = require("http");

const BASE_URL = process.env.BASE_URL || "http://localhost:3000";
const TOTAL_REQUESTS = parseInt(process.argv.find((a, i) => process.argv[i - 1] === "--requests") || "200", 10);
const CONCURRENCY = parseInt(process.argv.find((a, i) => process.argv[i - 1] === "--concurrency") || "10", 10);

const API_KEYS = ["demo-key-1", "demo-key-2", "test-key-1", "blocked-key"];
const ENDPOINTS = [
  { method: "GET", path: "/api/balance/0xAbcdef1234567890abcdef1234567890abcdef12" },
  { method: "GET", path: "/api/balance/0x1111111111111111111111111111111111111111" },
  {
    method: "POST",
    path: "/api/stake/intent",
    body: { amount: 100, validator: "0xGoodValidator000000000000000000000000000" },
  },
  {
    method: "POST",
    path: "/api/stake/intent",
    body: { amount: 50, validator: "0xBadAddress1111111111111111111111111111111" }, // blacklisted
  },
  {
    method: "POST",
    path: "/api/stake/intent",
    body: { amount: 5000, validator: "0xGoodValidator000000000000000000000000000" }, // exceeds max
  },
  {
    method: "POST",
    path: "/api/stake/submit",
    body: { txId: "test-tx-123", signature: "0xfakesignature1234567890" },
  },
];

const stats = {
  success: 0,
  errors: 0,
  rateLimited: 0,
  forbidden: 0,
  startTime: Date.now(),
};

/**
 * Make an HTTP request.
 */
function makeRequest(endpoint, apiKey) {
  return new Promise((resolve) => {
    const url = new URL(endpoint.path, BASE_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: endpoint.method,
      headers: {
        "Content-Type": "application/json",
        "x-api-key": apiKey,
      },
    };

    const req = http.request(options, (res) => {
      let body = "";
      res.on("data", (chunk) => (body += chunk));
      res.on("end", () => {
        if (res.statusCode === 429) stats.rateLimited++;
        else if (res.statusCode === 403) stats.forbidden++;
        else if (res.statusCode >= 200 && res.statusCode < 400) stats.success++;
        else stats.errors++;
        resolve(res.statusCode);
      });
    });

    req.on("error", () => {
      stats.errors++;
      resolve(0);
    });

    if (endpoint.body) {
      req.write(JSON.stringify(endpoint.body));
    }
    req.end();
  });
}

async function runBatch(batchSize) {
  const promises = [];
  for (let i = 0; i < batchSize; i++) {
    const endpoint = ENDPOINTS[Math.floor(Math.random() * ENDPOINTS.length)];
    const apiKey = API_KEYS[Math.floor(Math.random() * API_KEYS.length)];
    promises.push(makeRequest(endpoint, apiKey));
  }
  return Promise.all(promises);
}

async function main() {
  console.log("╔══════════════════════════════════════════╗");
  console.log("║        mini-DADL Load Test               ║");
  console.log("╠══════════════════════════════════════════╣");
  console.log(`║  Target:      ${BASE_URL.padEnd(25)} ║`);
  console.log(`║  Requests:    ${String(TOTAL_REQUESTS).padEnd(25)} ║`);
  console.log(`║  Concurrency: ${String(CONCURRENCY).padEnd(25)} ║`);
  console.log("╚══════════════════════════════════════════╝\n");

  let sent = 0;
  while (sent < TOTAL_REQUESTS) {
    const batchSize = Math.min(CONCURRENCY, TOTAL_REQUESTS - sent);
    await runBatch(batchSize);
    sent += batchSize;

    if (sent % 50 === 0 || sent === TOTAL_REQUESTS) {
      const elapsed = ((Date.now() - stats.startTime) / 1000).toFixed(1);
      const rps = (sent / parseFloat(elapsed)).toFixed(1);
      process.stdout.write(
        `\r  Progress: ${sent}/${TOTAL_REQUESTS} | ${rps} req/s | ` +
        `✅ ${stats.success} | 🚫 ${stats.rateLimited} | ⛔ ${stats.forbidden} | ❌ ${stats.errors}`
      );
    }
  }

  const totalTime = ((Date.now() - stats.startTime) / 1000).toFixed(2);

  console.log("\n");
  console.log("╔══════════════════════════════════════════╗");
  console.log("║              Results                     ║");
  console.log("╠══════════════════════════════════════════╣");
  console.log(`║  Duration:     ${(totalTime + "s").padEnd(24)} ║`);
  console.log(`║  Total Sent:   ${String(TOTAL_REQUESTS).padEnd(24)} ║`);
  console.log(`║  Successful:   ${String(stats.success).padEnd(24)} ║`);
  console.log(`║  Rate Limited: ${String(stats.rateLimited).padEnd(24)} ║`);
  console.log(`║  Forbidden:    ${String(stats.forbidden).padEnd(24)} ║`);
  console.log(`║  Errors:       ${String(stats.errors).padEnd(24)} ║`);
  console.log(`║  Avg RPS:      ${(TOTAL_REQUESTS / parseFloat(totalTime)).toFixed(1).padEnd(24)} ║`);
  console.log("╚══════════════════════════════════════════╝\n");
}

main().catch(console.error);