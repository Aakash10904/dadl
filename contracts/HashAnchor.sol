// SPDX-License-Identifier: MIT
pragma solidity ^0.8.19;

/**
 * @title HashAnchor
 * @notice Stores audit log anchors AND individual document hashes on-chain.
 */
contract HashAnchor {
    address public owner;

    // Audit-log anchoring (rolling)
    bytes32 public latestHash;
    uint256 public anchorCount;

    // Document-hash registry (persistent mapping)
    mapping(bytes32 => bool)    private storedHashes;
    mapping(bytes32 => uint256) private hashTimestamps;
    uint256 public storedHashCount;

    event HashAnchored(bytes32 indexed hash, uint256 indexed anchorId, uint256 timestamp);
    event HashStored(bytes32 indexed hash, uint256 timestamp);

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    // -- Audit-log anchoring --

    function anchor(bytes32 _hash) external onlyOwner {
        latestHash = _hash;
        anchorCount++;
        emit HashAnchored(_hash, anchorCount, block.timestamp);
    }

    function verifyLatest(bytes32 _hash) external view returns (bool) {
        return _hash == latestHash;
    }

    // -- Document-hash registry --

    function storeHash(bytes32 hash) external onlyOwner {
        require(!storedHashes[hash], "Hash already stored");
        storedHashes[hash]   = true;
        hashTimestamps[hash] = block.timestamp;
        storedHashCount++;
        emit HashStored(hash, block.timestamp);
    }

    function verifyHash(bytes32 hash) external view returns (bool) {
        return storedHashes[hash];
    }

    function getHashTimestamp(bytes32 hash) external view returns (uint256) {
        return hashTimestamps[hash];
    }
}
