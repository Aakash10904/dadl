require("dotenv").config();
require("@nomicfoundation/hardhat-ethers");

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.19",
    settings: {
      optimizer: { enabled: true, runs: 200 },
    },
  },

  networks: {
    // Ganache GUI  → port 7545, chainId 1337
    // Ganache CLI  → port 8545, chainId 1337
    // Hardhat node → port 8545, chainId 31337
    // We target whichever RPC_URL is set in .env (default: Ganache CLI)
    local: {
      url: process.env.RPC_URL || "http://127.0.0.1:8545",
      chainId: parseInt(process.env.CHAIN_ID || "1337", 10),
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
      gas: "auto",
      gasPrice: "auto",
    },

    // Alias kept for direct `--network ganache` flag
    ganache: {
      url: "http://127.0.0.1:8545",
      chainId: 1337,
      accounts: process.env.PRIVATE_KEY ? [process.env.PRIVATE_KEY] : [],
    },

    // Hardhat built-in node (npx hardhat node) — chainId 31337
    hardhat: {
      chainId: 31337,
    },
  },

  paths: {
    sources:   "./contracts",
    artifacts: "./artifacts",
    cache:     "./cache",
  },
};
