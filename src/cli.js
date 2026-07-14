#!/usr/bin/env node

/**
 * cli.js — Command-line interface for mini-DADL.
 * Query logs, verify integrity, and check system status.
 *
 * Usage:
 *   node src/cli.js status
 *   node src/cli.js logs --actor <key>
 *   node src/cli.js verify --log-id <id>
 *   node src/cli.js actors
 *   node src/cli.js anchors
 */

require("dotenv").config();

const { Command } = require("commander");
const db = require("./database");
const { verifyLogIntegrity } = require("./logger");

// Initialize database
db.initDatabase();

const program = new Command();

program
  .name("mini-dadl")
  .description("CLI for mini-DADL: Decentralized API Abuse Detection & Logging")
  .version("1.0.0");

// ---- status command ----
program
  .command("status")
  .description("Show system statistics and status")
  .action(() => {
    const stats = db.getStats();

    console.log("\n╔══════════════════════════════════════╗");
    console.log("║        mini-DADL System Status       ║");
    console.log("╠══════════════════════════════════════╣");
    console.log(`║  Total Logs:        ${String(stats.totalLogs).padStart(14)} ║`);
    console.log(`║  Flagged Logs:      ${String(stats.flaggedLogs).padStart(14)} ║`);
    console.log(`║  Total Actors:      ${String(stats.totalActors).padStart(14)} ║`);
    console.log(`║  Blocked Actors:    ${String(stats.blockedActors).padStart(14)} ║`);
    console.log(`║  Total Anchors:     ${String(stats.totalAnchors).padStart(14)} ║`);
    console.log(`║  Confirmed Anchors: ${String(stats.confirmedAnchors).padStart(14)} ║`);
    console.log("╠══════════════════════════════════════╣");

    if (stats.latestAnchor) {
      console.log(`║  Last Anchor:                        ║`);
      console.log(`║    Log ID:  ${String(stats.latestAnchor.log_id).padStart(24)} ║`);
      console.log(`║    Status:  ${String(stats.latestAnchor.status).padStart(24)} ║`);
      if (stats.latestAnchor.tx_hash) {
        console.log(`║    Tx:      ${stats.latestAnchor.tx_hash.substring(0, 24)} ║`);
      }
      console.log(`║    Time:    ${stats.latestAnchor.created_at.padStart(24)} ║`);
    } else {
      console.log("║  No anchors yet                      ║");
    }

    console.log("╚══════════════════════════════════════╝\n");
  });

// ---- logs command ----
program
  .command("logs")
  .description("Query audit logs")
  .option("-a, --actor <key>", "Filter by actor key ID")
  .option("-l, --limit <n>", "Number of entries to show", "20")
  .option("-f, --flagged", "Show only flagged entries")
  .action((opts) => {
    const logs = db.getLogs({
      actor: opts.actor,
      limit: parseInt(opts.limit, 10),
      flaggedOnly: opts.flagged || false,
    });

    if (logs.length === 0) {
      console.log("\nNo logs found.\n");
      return;
    }

    console.log(`\nShowing ${logs.length} log entries:\n`);
    console.log(
      "ID".padEnd(6) +
      "Actor".padEnd(16) +
      "Method".padEnd(8) +
      "Endpoint".padEnd(24) +
      "Status".padEnd(8) +
      "Flag".padEnd(6) +
      "Timestamp"
    );
    console.log("─".repeat(100));

    for (const log of logs) {
      const flag = log.flagged ? "⚠️ " : "  ";
      console.log(
        String(log.id).padEnd(6) +
        (log.actor || "anon").substring(0, 14).padEnd(16) +
        log.method.padEnd(8) +
        log.endpoint.substring(0, 22).padEnd(24) +
        String(log.response_status).padEnd(8) +
        flag.padEnd(6) +
        log.timestamp
      );
    }
    console.log("");
  });

// ---- verify command ----
program
  .command("verify")
  .description("Verify integrity of a log entry hash chain")
  .requiredOption("--log-id <id>", "Log entry ID to verify")
  .action((opts) => {
    const logId = parseInt(opts.logId, 10);
    const result = verifyLogIntegrity(logId);

    console.log("\n╔══════════════════════════════════════╗");
    console.log("║      Hash Chain Verification         ║");
    console.log("╠══════════════════════════════════════╣");
    console.log(`║  Log ID:       ${String(result.logId).padStart(20)} ║`);
    console.log(`║  Valid:        ${(result.valid ? "✅ YES" : "❌ NO").padStart(20)} ║`);
    console.log(`║  Chain Length: ${String(result.chainLength || 0).padStart(20)} ║`);
    console.log(`║  Start Log:   ${String(result.startLogId || "N/A").padStart(20)} ║`);

    if (result.anchorUsed) {
      console.log(`║  Anchor Used:  ${String(result.anchorUsed.id).padStart(20)} ║`);
      if (result.anchorUsed.txHash) {
        console.log(`║  Anchor Tx:    ${result.anchorUsed.txHash.substring(0, 20)} ║`);
      }
    }

    if (result.issues && result.issues.length > 0) {
      console.log("╠══════════════════════════════════════╣");
      console.log("║  Issues Found:                       ║");
      for (const issue of result.issues) {
        console.log(`║    Log ${issue.logId}: ${(issue.issue || "Hash mismatch").substring(0, 24)} ║`);
      }
    }

    if (result.error) {
      console.log(`║  Error: ${result.error.padStart(27)} ║`);
    }

    console.log("╚══════════════════════════════════════╝\n");
  });

// ---- actors command ----
program
  .command("actors")
  .description("List all registered actors")
  .action(() => {
    const actors = db.getAllActors();

    if (actors.length === 0) {
      console.log("\nNo actors registered.\n");
      return;
    }

    console.log(`\n${actors.length} registered actors:\n`);
    console.log(
      "ID".padEnd(6) +
      "Key ID".padEnd(20) +
      "Blocked".padEnd(10) +
      "Violations".padEnd(12) +
      "Risk Score".padEnd(12) +
      "Created"
    );
    console.log("─".repeat(80));

    for (const a of actors) {
      console.log(
        String(a.id).padEnd(6) +
        a.key_id.substring(0, 18).padEnd(20) +
        (a.is_blocked ? "🔴 YES" : "🟢 NO").padEnd(10) +
        String(a.violations).padEnd(12) +
        String(a.risk_score.toFixed(2)).padEnd(12) +
        a.created_at
      );
    }
    console.log("");
  });

// ---- anchors command ----
program
  .command("anchors")
  .description("List blockchain anchors")
  .action(() => {
    const anchors = db.getAllAnchors();

    if (anchors.length === 0) {
      console.log("\nNo anchors found.\n");
      return;
    }

    console.log(`\n${anchors.length} anchors:\n`);
    console.log(
      "ID".padEnd(6) +
      "Log ID".padEnd(10) +
      "Status".padEnd(14) +
      "Block".padEnd(12) +
      "Tx Hash".padEnd(44) +
      "Created"
    );
    console.log("─".repeat(110));

    for (const a of anchors) {
      console.log(
        String(a.id).padEnd(6) +
        String(a.log_id || "").padEnd(10) +
        a.status.padEnd(14) +
        String(a.block_number || "").padEnd(12) +
        (a.tx_hash || "N/A").substring(0, 42).padEnd(44) +
        a.created_at
      );
    }
    console.log("");
  });

program.parse();