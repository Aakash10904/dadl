/**
 * dashboard.js — mini-DADL frontend logic.
 * MetaMask connect, file upload (→ hash → blockchain), hash verification,
 * log-integrity verification, stats chart.
 */

"use strict";

const API_BASE = window.location.origin;

// ════════════════════════════════════════════════════════════════════════════
// Chart
// ════════════════════════════════════════════════════════════════════════════
const ctx = document.getElementById("rateChart").getContext("2d");
const rateChart = new Chart(ctx, {
  type: "bar",
  data: {
    labels: [],
    datasets: [
      { label: "Total",   data: [], backgroundColor: "#58a6ff55", borderColor: "#58a6ff", borderWidth: 1 },
      { label: "Flagged", data: [], backgroundColor: "#f8514955", borderColor: "#f85149", borderWidth: 1 },
    ],
  },
  options: {
    responsive: true, maintainAspectRatio: false,
    scales: {
      x: { ticks: { color: "#8b949e", maxRotation: 45 }, grid: { color: "#30363d" } },
      y: { beginAtZero: true, ticks: { color: "#8b949e" }, grid: { color: "#30363d" } },
    },
    plugins: { legend: { labels: { color: "#c9d1d9" } } },
  },
});

// ════════════════════════════════════════════════════════════════════════════
// MetaMask
// ════════════════════════════════════════════════════════════════════════════
let connectedWallet = null;

async function connectMetaMask() {
  if (!window.ethereum) {
    alert("MetaMask not detected. Install the MetaMask browser extension.");
    return;
  }
  try {
    const accounts = await window.ethereum.request({ method: "eth_requestAccounts" });
    connectedWallet = accounts[0];
    const badge = document.getElementById("wallet-badge");
    badge.innerHTML = `Connected: <span>${connectedWallet}</span>`;

    // Request chain switch to local (chainId 1337 = 0x539)
    try {
      await window.ethereum.request({
        method: "wallet_switchEthereumChain",
        params: [{ chainId: "0x539" }],        // 1337
      });
    } catch (switchErr) {
      if (switchErr.code === 4902) {
        // Chain not in MetaMask — add it
        await window.ethereum.request({
          method: "wallet_addEthereumChain",
          params: [{
            chainId:         "0x539",
            chainName:       "Local Ganache",
            rpcUrls:         ["http://127.0.0.1:8545"],
            nativeCurrency:  { name: "ETH", symbol: "ETH", decimals: 18 },
          }],
        });
      }
    }
  } catch (err) {
    console.error("MetaMask connect error:", err);
    alert("Could not connect MetaMask: " + err.message);
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Helpers
// ════════════════════════════════════════════════════════════════════════════

function showResult(elId, text, type) {
  const el = document.getElementById(elId);
  el.textContent  = text;
  el.className    = "result-box " + type;
  el.style.display = "block";
}

function escapeHtml(str) {
  const d = document.createElement("div");
  d.textContent = str || "";
  return d.innerHTML;
}

/**
 * Compute SHA-256 of an ArrayBuffer using the Web Crypto API.
 * Returns a lowercase 64-char hex string (no 0x prefix).
 */
async function sha256Buffer(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function readFileBuffer(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload  = (e) => resolve(e.target.result);
    reader.onerror = reject;
    reader.readAsArrayBuffer(file);
  });
}

// ════════════════════════════════════════════════════════════════════════════
// Upload document → hash → store on blockchain
// ════════════════════════════════════════════════════════════════════════════

async function uploadDocument() {
  const fileInput = document.getElementById("upload-file");
  if (!fileInput.files.length) {
    showResult("upload-result", "Please select a file first.", "invalid");
    return;
  }

  const file = fileInput.files[0];
  showResult("upload-result", `Hashing ${file.name} (${file.size} bytes)…`, "info");

  try {
    const form = new FormData();
    form.append("document", file);

    const res  = await fetch(`${API_BASE}/upload`, { method: "POST", body: form });
    const data = await res.json();

    if (!res.ok) {
      showResult("upload-result", `❌ Error: ${data.message || res.statusText}`, "invalid");
      return;
    }

    const bc = data.blockchain || {};
    showResult(
      "upload-result",
      `✅ Uploaded & hash stored\n\n` +
      `File:        ${data.filename || file.name}\n` +
      `Size:        ${data.sizeBytes} bytes\n` +
      `SHA-256:     ${data.hash}\n\n` +
      `Blockchain status: ${bc.status}\n` +
      (bc.txHash      ? `Tx Hash:     ${bc.txHash}\n`      : "") +
      (bc.blockNumber ? `Block:       ${bc.blockNumber}\n` : "") +
      (bc.reason      ? `Note:        ${bc.reason}\n`      : ""),
      "valid"
    );
  } catch (err) {
    showResult("upload-result", `❌ Network error: ${err.message}`, "invalid");
  }
}

async function uploadText() {
  const text = document.getElementById("upload-text").value.trim();
  if (!text) {
    showResult("upload-result", "Please enter some text first.", "invalid");
    return;
  }

  showResult("upload-result", "Sending…", "info");

  try {
    const res  = await fetch(`${API_BASE}/upload`, {
      method:  "POST",
      headers: { "Content-Type": "application/json" },
      body:    JSON.stringify({ content: text }),
    });
    const data = await res.json();

    if (!res.ok) {
      showResult("upload-result", `❌ Error: ${data.message || res.statusText}`, "invalid");
      return;
    }

    const bc = data.blockchain || {};
    showResult(
      "upload-result",
      `✅ Text hash stored\n\nSHA-256: ${data.hash}\nBlockchain: ${bc.status}\n` +
      (bc.txHash ? `Tx: ${bc.txHash}` : ""),
      "valid"
    );
  } catch (err) {
    showResult("upload-result", `❌ Network error: ${err.message}`, "invalid");
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Verify hash on blockchain
// ════════════════════════════════════════════════════════════════════════════

async function verifyHash() {
  const hashInput = document.getElementById("verify-hash").value.trim();
  if (!hashInput) {
    showResult("verify-result", "Please enter a SHA-256 hash.", "invalid");
    return;
  }

  const hash = hashInput.startsWith("0x") ? hashInput.slice(2).toLowerCase() : hashInput.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) {
    showResult("verify-result", "Invalid hash — must be a 64-char hex string.", "invalid");
    return;
  }

  showResult("verify-result", "Checking on-chain…", "info");

  try {
    const res  = await fetch(`${API_BASE}/verify?hash=${hash}`);
    const data = await res.json();

    if (data.verified) {
      showResult(
        "verify-result",
        `✅ VERIFIED — hash is on-chain\n\nHash:     ${data.hash}\nStored:   ${data.storedAt || "unknown"}\nOn-chain: ${data.onChain}`,
        "valid"
      );
    } else {
      showResult(
        "verify-result",
        `❌ NOT FOUND — hash not on-chain\n\nHash:   ${data.hash}\nReason: ${data.reason || "Hash was never stored"}`,
        "invalid"
      );
    }
  } catch (err) {
    showResult("verify-result", `❌ Network error: ${err.message}`, "invalid");
  }
}

async function verifyFile() {
  const fileInput = document.getElementById("verify-file");
  if (!fileInput.files.length) {
    showResult("verify-result", "Please select a file to verify.", "invalid");
    return;
  }

  const file = fileInput.files[0];
  showResult("verify-result", `Computing SHA-256 of ${file.name}…`, "info");

  try {
    const buffer = await readFileBuffer(file);
    const hash   = await sha256Buffer(buffer);

    // Populate the hash input so user can see it
    document.getElementById("verify-hash").value = hash;

    // Now call verify
    const res  = await fetch(`${API_BASE}/verify?hash=${hash}`);
    const data = await res.json();

    if (data.verified) {
      showResult(
        "verify-result",
        `✅ VERIFIED\n\nFile:   ${file.name}\nHash:   ${hash}\nStored: ${data.storedAt || "unknown"}`,
        "valid"
      );
    } else {
      showResult(
        "verify-result",
        `❌ NOT VERIFIED\n\nFile:   ${file.name}\nHash:   ${hash}\nReason: ${data.reason || "Hash not found on-chain"}`,
        "invalid"
      );
    }
  } catch (err) {
    showResult("verify-result", `❌ Error: ${err.message}`, "invalid");
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Log hash-chain integrity (existing)
// ════════════════════════════════════════════════════════════════════════════

async function verifyLog() {
  const logId = document.getElementById("verify-id").value;
  if (!logId) {
    showResult("log-verify-result", "Please enter a log ID.", "invalid");
    return;
  }

  try {
    const res  = await fetch(`${API_BASE}/api/verify/${logId}`);
    const data = await res.json();

    if (data.valid) {
      showResult(
        "log-verify-result",
        `✅ VERIFIED\nLog ID: ${data.logId}\nChain length: ${data.chainLength} entries\n` +
        `From log #${data.startLogId} to #${data.logId}\n` +
        (data.anchorUsed ? `Anchor #${data.anchorUsed.id} — Tx: ${data.anchorUsed.txHash || "local"}` : "No blockchain anchor in range"),
        "valid"
      );
    } else {
      showResult(
        "log-verify-result",
        `❌ VERIFICATION FAILED\nLog ID: ${data.logId || logId}\n` +
        (data.error  ? `Error: ${data.error}\n` : "") +
        (data.issues ? `Issues:\n${data.issues.map((i) => `  Log #${i.logId}: ${i.issue || "hash mismatch"}`).join("\n")}` : ""),
        "invalid"
      );
    }
  } catch (err) {
    showResult("log-verify-result", `Error: ${err.message}`, "invalid");
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Stats dashboard refresh
// ════════════════════════════════════════════════════════════════════════════

function formatUptime(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

async function refreshDashboard() {
  try {
    const res = await fetch(`${API_BASE}/api/stats`);
    if (!res.ok) return;
    const data = await res.json();

    document.getElementById("stat-requests").textContent = data.totalLogs.toLocaleString();
    document.getElementById("stat-flagged").textContent  = data.flaggedLogs.toLocaleString();
    document.getElementById("stat-actors").textContent   = data.totalActors.toLocaleString();
    document.getElementById("stat-blocked").textContent  = data.blockedActors.toLocaleString();
    document.getElementById("stat-anchors").textContent  = data.confirmedAnchors.toLocaleString();
    document.getElementById("stat-uptime").textContent   = formatUptime(data.uptime);

    if (data.rateHistory && data.rateHistory.length > 0) {
      rateChart.data.labels              = data.rateHistory.map((r) => (r.minute.split(" ")[1] || r.minute));
      rateChart.data.datasets[0].data   = data.rateHistory.map((r) => r.count);
      rateChart.data.datasets[1].data   = data.rateHistory.map((r) => r.flagged_count);
      rateChart.update("none");
    }

    const tbody = document.getElementById("actors-body");
    if (data.flaggedActors && data.flaggedActors.length > 0) {
      tbody.innerHTML = data.flaggedActors.map((a) => `
        <tr>
          <td>${escapeHtml(a.key_id)}</td>
          <td><span class="badge ${a.is_blocked ? "blocked" : "active"}">${a.is_blocked ? "BLOCKED" : "ACTIVE"}</span></td>
          <td>${a.violations}</td>
          <td>${a.risk_score.toFixed(2)}</td>
          <td>${a.created_at}</td>
        </tr>`).join("");
    } else {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#484f58;">No flagged actors</td></tr>';
    }
  } catch (err) {
    console.error("Dashboard refresh error:", err);
  }
}

refreshDashboard();
setInterval(refreshDashboard, 5000);
