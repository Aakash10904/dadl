/**
 * blockchain.js
 * Ethers.js integration for the HashAnchor contract on a local Ganache / Hardhat node.
 *
 * Exports:
 *   initBlockchain()         — call once at server start
 *   anchorHash(logId, hash)  — store audit-log hash (rolling anchor)
 *   verifyOnChain(hash)      — verify against latestHash
 *   storeDocumentHash(hash)  — store a document hash in the on-chain mapping
 *   verifyDocumentHash(hash) — check if a document hash is stored
 *   getBlockchainStatus()    — health / info object
 */

"use strict";

const { ethers } = require("ethers");
const db = require("./database");

// ── ABI ──────────────────────────────────────────────────────────────────────
// Matches contracts/HashAnchor.sol exactly.
const CONTRACT_ABI = [
  // Audit-log anchoring
  "function anchor(bytes32 _hash) external",
  "function verifyLatest(bytes32 _hash) external view returns (bool)",
  "function latestHash() external view returns (bytes32)",
  "function anchorCount() external view returns (uint256)",

  // Document-hash registry
  "function storeHash(bytes32 hash) external",
  "function verifyHash(bytes32 hash) external view returns (bool)",
  "function getHashTimestamp(bytes32 hash) external view returns (uint256)",
  "function storedHashCount() external view returns (uint256)",

  // Events
  "event HashAnchored(bytes32 indexed hash, uint256 indexed anchorId, uint256 timestamp)",
  "event HashStored(bytes32 indexed hash, uint256 timestamp)",
];

// ── State ─────────────────────────────────────────────────────────────────────
let provider     = null;
let wallet       = null;
let contract     = null;
let isConfigured = false;

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Convert a 64-char hex string (SHA-256 output) to a bytes32 value for ethers.
 * SHA-256 → 32 bytes → 64 hex chars → prepend 0x.
 * WHY: ethers v6 requires the 0x prefix; the hash from crypto.createHash is raw hex.
 */
function toBytes32(hexHash) {
  // Strip leading 0x if caller accidentally included it
  const clean = hexHash.startsWith("0x") ? hexHash.slice(2) : hexHash;
  if (clean.length !== 64) {
    throw new Error(`Expected 64-char hex hash, got ${clean.length} chars: ${clean}`);
  }
  return "0x" + clean;
}

// ── Init ──────────────────────────────────────────────────────────────────────

/**
 * Initialize provider, wallet, and contract instance.
 * Safe to call at startup — returns false if env vars are missing.
 */
function initBlockchain() {
  const rpcUrl          = process.env.RPC_URL;
  const privateKey      = process.env.PRIVATE_KEY;
  const contractAddress = process.env.CONTRACT_ADDRESS;

  // Detect placeholder values
  const missing = (v) => !v || v.includes("YOUR_") || v.trim() === "";

  if (missing(rpcUrl)) {
    console.log("[Blockchain] RPC_URL not set — blockchain anchoring disabled.");
    return false;
  }
  if (missing(privateKey)) {
    console.log("[Blockchain] PRIVATE_KEY not set — blockchain anchoring disabled.");
    return false;
  }

  try {
    provider = new ethers.JsonRpcProvider(rpcUrl);
    wallet   = new ethers.Wallet(privateKey, provider);
    console.log(`[Blockchain] Wallet: ${wallet.address}`);
    console.log(`[Blockchain] RPC:    ${rpcUrl}`);

    if (contractAddress && contractAddress.startsWith("0x") && contractAddress.length === 42) {
      contract     = new ethers.Contract(contractAddress, CONTRACT_ABI, wallet);
      isConfigured = true;
      console.log(`[Blockchain] Contract: ${contractAddress}`);
    } else {
      console.log("[Blockchain] CONTRACT_ADDRESS missing — run: node scripts/deploy-contract.js");
      isConfigured = false;
    }

    return isConfigured;
  } catch (err) {
    console.error("[Blockchain] Init failed:", err.message);
    return false;
  }
}

// ── Audit-log anchoring ───────────────────────────────────────────────────────

/**
 * Anchor the latest audit-log hash on-chain.
 * Falls back to local-only record if blockchain is not configured.
 */
async function anchorHash(logId, hash) {
  if (!isConfigured || !contract) {
    const anchorId = db.insertAnchor(logId, hash);
    db.updateAnchor(anchorId, null, null, "local-only");
    return { anchorId, status: "local-only" };
  }

  const anchorId = db.insertAnchor(logId, hash);

  try {
    console.log(`[Blockchain] Anchoring log #${logId}…`);
    const bytes32Hash = toBytes32(hash);

    const tx      = await contract.anchor(bytes32Hash);
    console.log(`[Blockchain] Tx sent: ${tx.hash}`);

    const receipt = await tx.wait();
    console.log(`[Blockchain] Confirmed in block ${receipt.blockNumber}`);

    db.updateAnchor(anchorId, tx.hash, receipt.blockNumber, "confirmed");

    if (global.metrics) global.metrics.totalAnchors++;

    return {
      anchorId,
      txHash:      tx.hash,
      blockNumber: receipt.blockNumber,
      status:      "confirmed",
    };
  } catch (err) {
    console.error("[Blockchain] anchor() failed:", err.message);
    db.updateAnchor(anchorId, null, null, "failed");
    return { anchorId, status: "failed", error: err.message };
  }
}

/**
 * Verify a hash against the on-chain latestHash.
 */
async function verifyOnChain(hash) {
  if (!isConfigured || !contract) {
    return { verified: false, reason: "Blockchain not configured" };
  }

  try {
    const bytes32Hash  = toBytes32(hash);
    const isMatch      = await contract.verifyLatest(bytes32Hash);
    const latestHash   = await contract.latestHash();
    const anchorCount  = await contract.anchorCount();

    return {
      verified:    isMatch,
      onChainHash: latestHash,
      anchorCount: Number(anchorCount),
    };
  } catch (err) {
    return { verified: false, reason: err.message };
  }
}

// ── Document-hash registry ────────────────────────────────────────────────────

/**
 * Store a document hash in the on-chain mapping (storeHash).
 * @param {string} hash  64-char lowercase hex SHA-256 (no 0x prefix).
 */
async function storeDocumentHash(hash) {
  if (!isConfigured || !contract) {
    // Graceful degradation: record locally
    return {
      status:  "local-only",
      hash,
      reason:  "Blockchain not configured",
    };
  }

  try {
    const bytes32Hash = toBytes32(hash);
    console.log(`[Blockchain] storeHash(${hash.slice(0, 16)}…)`);

    const tx      = await contract.storeHash(bytes32Hash);
    const receipt = await tx.wait();

    console.log(`[Blockchain] HashStored in block ${receipt.blockNumber}`);

    return {
      status:      "confirmed",
      hash,
      txHash:      tx.hash,
      blockNumber: receipt.blockNumber,
    };
  } catch (err) {
    // "Hash already stored" is a revert — tell the caller cleanly
    if (err.message.includes("Hash already stored")) {
      return { status: "duplicate", hash, reason: "Hash already stored on-chain" };
    }
    console.error("[Blockchain] storeHash failed:", err.message);
    return { status: "failed", hash, error: err.message };
  }
}

/**
 * Verify a document hash against the on-chain mapping (verifyHash).
 * @param {string} hash  64-char lowercase hex SHA-256 (no 0x prefix).
 */
async function verifyDocumentHash(hash) {
  if (!isConfigured || !contract) {
    return {
      verified: false,
      hash,
      reason:   "Blockchain not configured",
    };
  }

  try {
    const bytes32Hash  = toBytes32(hash);
    const exists       = await contract.verifyHash(bytes32Hash);
    const tsRaw        = await contract.getHashTimestamp(bytes32Hash);
    const storedAt     = Number(tsRaw) > 0
      ? new Date(Number(tsRaw) * 1000).toISOString()
      : null;

    return {
      verified:     exists,
      hash,
      storedAt,
      onChain:      true,
    };
  } catch (err) {
    return { verified: false, hash, reason: err.message };
  }
}

// ── Status ────────────────────────────────────────────────────────────────────

async function getBlockchainStatus() {
  if (!isConfigured || !provider || !wallet || !contract) {
    return {
      configured: false,
      message:    "Blockchain not configured — check RPC_URL, PRIVATE_KEY, CONTRACT_ADDRESS in .env",
    };
  }

  try {
    const [balance, network, anchorCount, storedHashCount] = await Promise.all([
      provider.getBalance(wallet.address),
      provider.getNetwork(),
      contract.anchorCount(),
      contract.storedHashCount(),
    ]);

    return {
      configured:       true,
      walletAddress:    wallet.address,
      balance:          ethers.formatEther(balance),
      network:          network.name,
      chainId:          Number(network.chainId),
      contractAddress:  await contract.getAddress(),
      anchorCount:      Number(anchorCount),
      storedHashCount:  Number(storedHashCount),
    };
  } catch (err) {
    return { configured: true, error: err.message };
  }
}

// ── Deploy helper (called from CLI / seed scripts) ────────────────────────────

async function deployContract() {
  if (!provider || !wallet) {
    throw new Error("Blockchain not initialized. Check RPC_URL and PRIVATE_KEY.");
  }

  // Load artifact compiled by hardhat
  const fs   = require("fs");
  const path = require("path");
  const artifactPath = path.join(
    __dirname, "..", "artifacts", "contracts", "HashAnchor.sol", "HashAnchor.json"
  );

  if (!fs.existsSync(artifactPath)) {
    throw new Error("Artifact not found. Run: npx hardhat compile");
  }

  const { abi, bytecode } = JSON.parse(fs.readFileSync(artifactPath, "utf-8"));

  const balance = await provider.getBalance(wallet.address);
  if (balance === 0n) throw new Error("Wallet has no ETH.");

  const factory  = new ethers.ContractFactory(abi, bytecode, wallet);
  const deployed = await factory.deploy();
  await deployed.waitForDeployment();

  const address = await deployed.getAddress();
  console.log(`[Blockchain] Contract deployed at: ${address}`);

  // Reconnect with new address
  contract     = new ethers.Contract(address, CONTRACT_ABI, wallet);
  isConfigured = true;

  return address;
}

// ── Exports ───────────────────────────────────────────────────────────────────
module.exports = {
  initBlockchain,
  deployContract,
  anchorHash,
  verifyOnChain,
  storeDocumentHash,
  verifyDocumentHash,
  getBlockchainStatus,
  CONTRACT_ABI,
  getProvider: () => provider,
  getWallet:   () => wallet,
};
