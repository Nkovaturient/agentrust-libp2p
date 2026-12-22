// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * StakeLock — the smallest slashable bond the stake scenarios use.
 *
 * One bond per Peer ID hash (sha256 of the libp2p Peer ID string, computed
 * off-chain). A holder locks ETH until `lockUntil`; the arbiter proposes a slash
 * with an evidence hash; the funds move only after the dispute window unless
 * someone challenges first. The verifier never reads this contract inside
 * verify(): it reads a pinned snapshot taken from it.
 *
 * The contract binds a slash to `evidenceHash`; it cannot judge the evidence.
 * Deliberately absent: access control on lock/withdraw, adjudication of a
 * challenge, a decentralised arbiter, and more than one evidence kind.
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
    }

    address public immutable arbiter;
    uint64 public immutable disputeWindow;

    mapping(bytes32 => Bond) private bonds;

    event Locked(bytes32 indexed peerIdHash, uint256 units, uint64 lockUntil);
    event Withdrawn(bytes32 indexed peerIdHash, uint256 units);
    event SlashProposed(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, uint64 unlockAt);
    event SlashChallenged(bytes32 indexed peerIdHash, bytes32 evidenceHash);
    event SlashSettled(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash);

    constructor(address arbiter_, uint64 disputeWindow_) {
        require(arbiter_ != address(0), "arbiter");
        arbiter = arbiter_;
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

    /// @notice Propose a slash. Funds move on settle(), not here.
    function slash(bytes32 peerIdHash, uint256 amount, bytes32 evidenceHash) external {
        require(msg.sender == arbiter, "arbiter only");
        require(evidenceHash != bytes32(0), "evidence");
        Bond storage b = bonds[peerIdHash];
        require(!b.slashed, "slashed");
        require(!b.pendingActive, "slash pending");
        uint256 taken = amount >= b.units ? b.units : amount;
        b.pendingAmount = taken;
        b.pendingEvidence = evidenceHash;
        b.pendingUnlock = uint64(block.timestamp + disputeWindow);
        b.pendingActive = true;
        b.slashed = true; // fail closed: a proposed slash is not a live bond
        emit SlashProposed(peerIdHash, taken, evidenceHash, b.pendingUnlock);
    }

    /// @notice Cancel a proposed slash during the window. No adjudication.
    function challenge(bytes32 peerIdHash, bytes32 evidenceHash) external {
        Bond storage b = bonds[peerIdHash];
        require(b.pendingActive, "no pending slash");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        b.pendingActive = false;
        b.slashed = false;
        emit SlashChallenged(peerIdHash, evidenceHash);
    }

    /// @notice Move the slashed amount to the arbiter after the window.
    function settle(bytes32 peerIdHash) external {
        Bond storage b = bonds[peerIdHash];
        require(b.pendingActive, "no pending slash");
        require(block.timestamp >= b.pendingUnlock, "window open");
        uint256 amount = b.pendingAmount;
        b.pendingActive = false;
        b.units -= amount;
        (bool ok, ) = arbiter.call{value: amount}("");
        require(ok, "transfer");
        emit SlashSettled(peerIdHash, amount, b.pendingEvidence);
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
}
