#!/usr/bin/env node

/**
 * seed-blocklist.js — Seed the database with demo API keys and blocklists.
 * Run once on first startup to populate initial data.
 */

require("dotenv").config();

const fs = require("fs");
const path = require("path");
const bcrypt = require("bcrypt");
const db = require("../src/database");

const BCRYPT_ROUNDS = parseInt(process.env.BCRYPT_ROUNDS || "10", 10);

// Ensure data directory exists
const dataDir = path.join(__dirname, "..", "data");
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Initialize database
db.initDatabase();
console.log("[Seed] Database initialized.");

// ---- Seed API keys ----
const demoKeys = [
  { keyId: "demo-key-1", raw: "demo-key-1", blocked: false },
  { keyId: "demo-key-2", raw: "demo-key-2", blocked: false },
  { keyId: "blocked-key", raw: "blocked-key", blocked: true },
  { keyId: "test-key-1", raw: "test-key-1", blocked: false },
];

for (const key of demoKeys) {
  const existing = db.getActor(key.keyId);
  if (!existing) {
    const hash = bcrypt.hashSync(key.raw, BCRYPT_ROUNDS);
    db.upsertActor(key.keyId, hash);

    if (key.blocked) {
      db.blockActor(key.keyId);
    }

    console.log(`[Seed] Actor created: ${key.keyId} (blocked: ${key.blocked})`);
  } else {
    console.log(`[Seed] Actor already exists: ${key.keyId}`);
  }
}

// ---- Write blocklist JSON ----
const blocklist = {
  keys: ["blocked-key"],
  ips: ["192.168.66.6", "10.0.0.666"],
};

const blocklistPath = path.join(dataDir, "blocklist.json");
fs.writeFileSync(blocklistPath, JSON.stringify(blocklist, null, 2));
console.log(`[Seed] Blocklist written to ${blocklistPath}`);

// ---- Write risky addresses JSON ----
const riskyAddresses = [
  "0xBadAddress1111111111111111111111111111111",
  "0xScam222222222222222222222222222222222222",
  "0xMalicious33333333333333333333333333333333",
  "0xPhishing4444444444444444444444444444444444",
  "0xDead000000000000000000000000000000000000",
  "0x1234567890abcdef1234567890abcdef12345678",
];

const riskyPath = path.join(dataDir, "risky-addresses.json");
fs.writeFileSync(riskyPath, JSON.stringify(riskyAddresses, null, 2));
console.log(`[Seed] Risky addresses written to ${riskyPath}`);

console.log("[Seed] Seeding complete.");