#!/usr/bin/env node
/**
 * deploy-contract.js
 * Deploys HashAnchor.sol to a local Ganache / Hardhat node.
 *
 * Usage:
 *   node scripts/deploy-contract.js
 *
 * Prerequisites:
 *   1. npx hardhat compile           ← generates artifacts/
 *   2. Start Ganache or: npx hardhat node
 *   3. Set RPC_URL and PRIVATE_KEY in .env
 */

require("dotenv").config();

const { ethers } = require("ethers");
const fs   = require("fs");
const path = require("path");

async function main() {
  console.log("╔══════════════════════════════════════════╗");
  console.log("║   Deploy HashAnchor — Local Blockchain   ║");
  console.log("╚══════════════════════════════════════════╝\n");

  // ── 1. Config ────────────────────────────────────────────────────────────
  const rpcUrl     = process.env.RPC_URL     || "http://127.0.0.1:8545";
  const privateKey = process.env.PRIVATE_KEY || "";

  if (!privateKey || privateKey.includes("YOUR_") || privateKey.trim() === "") {
    console.error("❌  PRIVATE_KEY not set in .env.");
    console.error("    Copy the first private key shown by Ganache / `npx hardhat node`.");
    process.exit(1);
  }

  // ── 2. Load compiled artifact ────────────────────────────────────────────
  const artifactPath = path.join(
    __dirname, "..", "artifacts", "contracts", "HashAnchor.sol", "HashAnchor.json"
  );

  if (!fs.existsSync(artifactPath)) {
    console.error("❌  Compiled artifact not found at:", artifactPath);
    console.error("    Run:  npx hardhat compile");
    process.exit(1);
  }

  const { abi, bytecode } = JSON.parse(fs.readFileSync(artifactPath, "utf-8"));
  console.log("✅  Artifact loaded from", path.relative(process.cwd(), artifactPath));

  // ── 3. Connect ───────────────────────────────────────────────────────────
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const wallet   = new ethers.Wallet(privateKey, provider);

  console.log(`\nRPC:     ${rpcUrl}`);
  console.log(`Wallet:  ${wallet.address}`);

  const balance = await provider.getBalance(wallet.address);
  console.log(`Balance: ${ethers.formatEther(balance)} ETH`);

  if (balance === 0n) {
    console.error("\n❌  Wallet has 0 ETH. Fund it from Ganache or use `npx hardhat node`.");
    process.exit(1);
  }

  const network = await provider.getNetwork();
  console.log(`Network: chainId ${network.chainId}\n`);

  // ── 4. Deploy ────────────────────────────────────────────────────────────
  console.log("Deploying HashAnchor...");
  const factory  = new ethers.ContractFactory(abi, bytecode, wallet);
  const contract = await factory.deploy();

  console.log(`Tx hash: ${contract.deploymentTransaction().hash}`);
  console.log("Waiting for confirmation...");

  await contract.waitForDeployment();
  const address = await contract.getAddress();

  console.log(`\n✅  Contract deployed at: ${address}`);

  // ── 5. Auto-patch .env ───────────────────────────────────────────────────
  const envPath = path.join(__dirname, "..", ".env");
  if (fs.existsSync(envPath)) {
    let env = fs.readFileSync(envPath, "utf-8");
    if (/^CONTRACT_ADDRESS=.*/m.test(env)) {
      env = env.replace(/^CONTRACT_ADDRESS=.*/m, `CONTRACT_ADDRESS=${address}`);
    } else {
      env += `\nCONTRACT_ADDRESS=${address}\n`;
    }
    fs.writeFileSync(envPath, env);
    console.log(`📝  .env updated: CONTRACT_ADDRESS=${address}`);
  }

  // ── 6. Save contract-info.json ───────────────────────────────────────────
  const dataDir = path.join(__dirname, "..", "data");
  if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

  const info = {
    address,
    chainId:     Number(network.chainId),
    rpcUrl,
    deployer:    wallet.address,
    deployedAt:  new Date().toISOString(),
    txHash:      contract.deploymentTransaction().hash,
  };
  fs.writeFileSync(path.join(dataDir, "contract-info.json"), JSON.stringify(info, null, 2));
  console.log("📄  data/contract-info.json saved.\n");

  console.log("🎉  Done!  Next: npm start");
}

main().catch((err) => {
  console.error("\n❌  Deployment failed:", err.message);
  process.exit(1);
});
