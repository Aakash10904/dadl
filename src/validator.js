/**
 * validator.js — Intent-based validation for staking transactions.
 * Validates intents against business rules and risk intelligence.
 */

const fs = require("fs");
const path = require("path");
const { v4: uuidv4 } = require("uuid");
const db = require("./database");

// Load risky addresses from JSON file
let riskyAddresses = [];
const riskyPath = path.join(__dirname, "..", "data", "risky-addresses.json");

function loadRiskyAddresses() {
  try {
    if (fs.existsSync(riskyPath)) {
      riskyAddresses = JSON.parse(fs.readFileSync(riskyPath, "utf-8"));
      console.log(`[Validator] Loaded ${riskyAddresses.length} risky addresses`);
    }
  } catch (err) {
    console.error("[Validator] Failed to load risky addresses:", err.message);
  }
}

// Load on startup
loadRiskyAddresses();

/**
 * Validate a staking intent and construct a mock unsigned transaction.
 *
 * @param {string} actor - The actor (API key) submitting the intent.
 * @param {Object} intent - The intent object { amount, validator }.
 * @returns {Object} Validation result with unsigned tx or rejection reason.
 */
function validateStakeIntent(actor, intent) {
  const { amount, validator } = intent;
  const errors = [];

  // 1. Basic field validation
  if (amount === undefined || amount === null) {
    errors.push("amount is required");
  }
  if (typeof amount !== "number" || isNaN(amount)) {
    errors.push("amount must be a valid number");
  }
  if (!validator || typeof validator !== "string") {
    errors.push("validator address is required");
  }

  if (errors.length > 0) {
    const result = {
      valid: false,
      status: "rejected",
      reason: errors.join("; "),
    };
    db.insertIntent(actor, amount || 0, validator || "unknown", "rejected", result.reason, null);
    return result;
  }

  // 2. Business rules
  if (amount <= 0) {
    const result = {
      valid: false,
      status: "rejected",
      reason: "amount must be greater than 0",
    };
    db.insertIntent(actor, amount, validator, "rejected", result.reason, null);
    return result;
  }

  if (amount > 1000) {
    const result = {
      valid: false,
      status: "rejected",
      reason: "amount exceeds maximum of 1000",
    };
    db.insertIntent(actor, amount, validator, "rejected", result.reason, null);
    return result;
  }

  // 3. Risk intelligence check
  const normalizedValidator = validator.toLowerCase();
  const isRisky = riskyAddresses.some(
    (addr) => addr.toLowerCase() === normalizedValidator
  );

  if (isRisky) {
    const result = {
      valid: false,
      status: "rejected",
      reason: "validator is blacklisted",
    };
    db.insertIntent(actor, amount, validator, "rejected", result.reason, null);
    return result;
  }

  // 4. Construct mock unsigned transaction
  const unsignedTx = {
    txId: uuidv4(),
    type: "stake",
    from: actor,
    to: validator,
    value: amount.toString(),
    data: `0x${Buffer.from(JSON.stringify({ action: "stake", amount, validator })).toString("hex")}`,
    nonce: Math.floor(Math.random() * 100000),
    gasLimit: "21000",
    gasPrice: "20000000000",
    chainId: 11155111, // Sepolia
    timestamp: new Date().toISOString(),
  };

  // 5. Verify the transaction matches the intent
  const txMatchesIntent =
    parseFloat(unsignedTx.value) === amount && unsignedTx.to === validator;

  if (!txMatchesIntent) {
    const result = {
      valid: false,
      status: "rejected",
      reason: "Constructed transaction does not match intent",
    };
    db.insertIntent(actor, amount, validator, "rejected", result.reason, null);
    return result;
  }

  // 6. All checks passed
  db.insertIntent(actor, amount, validator, "approved", null, unsignedTx);

  return {
    valid: true,
    status: "approved",
    unsignedTransaction: unsignedTx,
    message: "Intent validated. Sign and submit to /api/stake/submit.",
  };
}

/**
 * Validate a mock signed transaction submission.
 * In a real system, this would verify the cryptographic signature.
 */
function validateStakeSubmission(actor, signedTx) {
  if (!signedTx || !signedTx.txId || !signedTx.signature) {
    return {
      valid: false,
      status: "rejected",
      reason: "Invalid signed transaction format. Need txId and signature.",
    };
  }

  // Mock signature verification — just check it exists and is non-empty
  if (typeof signedTx.signature !== "string" || signedTx.signature.length < 10) {
    return {
      valid: false,
      status: "rejected",
      reason: "Invalid signature",
    };
  }

  return {
    valid: true,
    status: "submitted",
    txId: signedTx.txId,
    message: "Transaction submitted successfully (mock).",
  };
}

module.exports = {
  validateStakeIntent,
  validateStakeSubmission,
  loadRiskyAddresses,
};