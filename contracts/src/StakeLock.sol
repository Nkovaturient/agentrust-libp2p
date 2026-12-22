// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * StakeLock — the smallest slashable bond the stake scenarios use.
 *
 * One bond per Peer ID hash (sha256 of the libp2p Peer ID string, computed
 * off-chain). A holder locks ETH until `lockUntil`; a set of arbiters approves a
 * slash with an evidence hash; the funds move only after `threshold` distinct
 * arbiters approved AND the dispute window passed without a challenge. The verifier never reads this contract inside
 * verify(): it reads a pinned snapshot taken from it.
 *
 * The contract binds a slash to `evidenceHash`; it cannot judge the evidence.
 * Deliberately absent: access control on lock/withdraw, adjudication of a
 * challenge, an on-chain check of the evidence bytes, and more than one
 * evidence kind. The arbiter set is a constructor parameter, so the whole
 * guarantee is only as good as who chose it.
 * See docs/SCENARIO-21-DESIGN.md.
 */
contract StakeLock {
    struct Bond {
        uint256 units;      // wei currently bonded
        uint64 lockUntil;   // unix seconds
        bool slashed;       // settled or pending: either way, not a live bond
        uint256 pendingAmount;
        bytes32 pendingEvidence;
        uint64 pendingUnlock;
        bool pendingActive;
        uint256 approvals;
    }

    address[] public arbiters;
    mapping(address => bool) public isArbiter;
    uint256 public immutable threshold;
    uint64 public immutable disputeWindow;

    mapping(bytes32 => Bond) private bonds;
    mapping(bytes32 => mapping(address => bool)) private approvedBy;

    event Locked(bytes32 indexed peerIdHash, uint256 units, uint64 lockUntil);
    event Withdrawn(bytes32 indexed peerIdHash, uint256 units);
    event SlashProposed(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, uint64 unlockAt);
    event SlashApproved(bytes32 indexed peerIdHash, address arbiter, uint256 approvals);
    event SlashChallenged(bytes32 indexed peerIdHash, bytes32 evidenceHash);
    event SlashSettled(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash);

    constructor(address[] memory arbiters_, uint256 threshold_, uint64 disputeWindow_) {
        require(arbiters_.length > 0, "arbiters");
        require(threshold_ > 0 && threshold_ <= arbiters_.length, "threshold");
        for (uint256 i = 0; i < arbiters_.length; i++) {
            address a = arbiters_[i];
            require(a != address(0) && !isArbiter[a], "arbiter");
            isArbiter[a] = true;
            arbiters.push(a);
        }
        threshold = threshold_;
        disputeWindow = disputeWindow_;
    }

    function lock(bytes32 peerIdHash, uint64 lockUntil) external payable {
        require(msg.value > 0, "units");
        require(lockUntil > block.timestamp, "lockUntil");
        Bond storage b = bonds[peerIdHash];
        require(!b.slashed, "slashed");
        b.units += msg.value;
        b.lockUntil = lockUntil;
        emit Locked(peerIdHash, b.units, lockUntil);
    }

    function withdraw(bytes32 peerIdHash) external {
        Bond storage b = bonds[peerIdHash];
        require(!b.slashed, "slashed");
        require(!b.pendingActive, "slash pending");
        require(b.lockUntil != 0 && block.timestamp >= b.lockUntil, "locked");
        uint256 amount = b.units;
        delete bonds[peerIdHash];
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer");
        emit Withdrawn(peerIdHash, amount);
    }

    /// @notice Propose or approve a slash. Funds move on settle(), not here.
    /// One call per arbiter per bond. A different evidence hash opens a new
    /// proposal and resets approvals, so approvals always refer to one hash.
    function slash(bytes32 peerIdHash, uint256 amount, bytes32 evidenceHash) external {
        require(isArbiter[msg.sender], "arbiter only");
        require(evidenceHash != bytes32(0), "evidence");
        Bond storage b = bonds[peerIdHash];

        if (b.pendingActive && b.pendingEvidence != evidenceHash) {
            // Different evidence: this opens a fresh proposal, but only if the
            // previous one was not already settled.
            _clearPending(b, peerIdHash);
            b.slashed = false;
        }

        if (!b.pendingActive) {
            require(!b.slashed, "slashed");
            uint256 taken = amount >= b.units ? b.units : amount;
            b.pendingAmount = taken;
            b.pendingEvidence = evidenceHash;
            b.pendingUnlock = uint64(block.timestamp + disputeWindow);
            b.pendingActive = true;
            b.slashed = true; // fail closed: a proposed slash is not a live bond
            emit SlashProposed(peerIdHash, taken, evidenceHash, b.pendingUnlock);
        }

        require(!approvedBy[peerIdHash][msg.sender], "already approved");
        approvedBy[peerIdHash][msg.sender] = true;
        b.approvals += 1;
        emit SlashApproved(peerIdHash, msg.sender, b.approvals);
    }

    function _clearPending(Bond storage b, bytes32 peerIdHash) private {
        b.pendingAmount = 0;
        b.pendingEvidence = bytes32(0);
        b.pendingUnlock = 0;
        b.pendingActive = false;
        b.approvals = 0;
        for (uint256 i = 0; i < arbiters.length; i++) {
            approvedBy[peerIdHash][arbiters[i]] = false;
        }
    }

    /// @notice Cancel a proposed slash during the window. No adjudication.
    function challenge(bytes32 peerIdHash, bytes32 evidenceHash) external {
        Bond storage b = bonds[peerIdHash];
        require(b.pendingActive, "no pending slash");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        _clearPending(b, peerIdHash);
        b.slashed = false;
        emit SlashChallenged(peerIdHash, evidenceHash);
    }

    /// @notice Move the slashed amount to the arbiter after the window.
    function settle(bytes32 peerIdHash) external {
        Bond storage b = bonds[peerIdHash];
        require(b.pendingActive, "no pending slash");
        require(b.approvals >= threshold, "threshold not met");
        require(block.timestamp >= b.pendingUnlock, "window open");
        uint256 amount = b.pendingAmount;
        bytes32 evidence = b.pendingEvidence;
        _clearPending(b, peerIdHash);
        b.units -= amount;
        // Proceeds go to the arbiter set pro rata-free: the first arbiter is the
        // treasury sink in this PoC, recorded as such in the scenario row.
        (bool ok, ) = arbiters[0].call{value: amount}("");
        require(ok, "transfer");
        emit SlashSettled(peerIdHash, amount, evidence);
    }

    function lockOf(bytes32 peerIdHash)
        external
        view
        returns (uint256 units, uint64 lockUntil, bool slashed, bytes32 evidenceHash)
    {
        Bond storage b = bonds[peerIdHash];
        evidenceHash = b.pendingActive ? b.pendingEvidence : bytes32(0);
        return (b.units, b.lockUntil, b.slashed, evidenceHash);
    }

    function approvalsOf(bytes32 peerIdHash) external view returns (uint256 approvals, uint256 required) {
        return (bonds[peerIdHash].approvals, threshold);
    }
}
