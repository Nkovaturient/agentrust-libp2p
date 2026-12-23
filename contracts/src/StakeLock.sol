// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * StakeLock — a slashable bond with bonded proposals and bonded challenges.
 *
 * One bond per Peer ID hash (sha256 of the libp2p Peer ID string, computed
 * off-chain). A holder locks ETH until `lockUntil`. A proposer set opens a slash
 * with an evidence hash and a proposer bond; anything else may challenge it with
 * a challenge bond; a reviewer set then decides. Funds move only through
 * `settle` (unchallenged, after the dispute window) or `adjudicate` (after the
 * review round).
 *
 * The contract binds `evidenceHash` and records who attested. It cannot judge
 * the evidence: for `double-issue` the verdict is a recomputation the reviewers
 * do off-chain. See docs/SCENARIO-21-DESIGN.md and docs/SCENARIO-24-DESIGN.md.
 *
 * Deliberately absent: access control on lock/withdraw, evidence validation,
 * reviewer staking, and a fair split of proceeds (they go to proposers[0]).
 */
contract StakeLock {
    uint8 private constant IDLE = 0;
    uint8 private constant PENDING = 1;
    uint8 private constant CHALLENGED = 2;
    uint8 private constant SETTLED = 3;

    struct Bond {
        uint256 units;          // wei currently bonded
        uint64 lockUntil;       // unix seconds
        uint8 state;
        uint256 pendingAmount;
        bytes32 pendingEvidence;
        uint64 pendingUnlock;   // end of the unchallenged dispute window
        uint64 reviewUnlock;    // end of the review round
        uint256 approvals;      // proposer approvals
        uint256 reviewApprove;
        uint256 reviewReject;
        uint256 slashBondHeld;
        uint256 challengeBondHeld;
        address challenger;
        address proposer;
    }

    address[] public proposers;
    mapping(address => bool) public isProposer;
    address[] public reviewers;
    mapping(address => bool) public isReviewer;
    uint256 public immutable proposerThreshold;
    uint256 public immutable reviewerThreshold;
    uint64 public immutable disputeWindow;
    uint64 public immutable reviewWindow;
    uint256 public immutable slashBond;
    uint256 public immutable challengeBond;
    uint256 public immutable reviewerBond;

    bool private entered;

    mapping(bytes32 => Bond) private bonds;
    mapping(bytes32 => mapping(address => bool)) private approvedBy;
    mapping(bytes32 => mapping(address => uint8)) private reviewVote; // 1 approve, 2 reject
    mapping(bytes32 => mapping(address => uint256)) private reviewStake;

    event Locked(bytes32 indexed peerIdHash, uint256 units, uint64 lockUntil);
    event Withdrawn(bytes32 indexed peerIdHash, uint256 units);
    event SlashProposed(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, uint64 unlockAt);
    event SlashApproved(bytes32 indexed peerIdHash, address proposer, uint256 approvals);
    event Challenged(bytes32 indexed peerIdHash, address challenger, bytes32 evidenceHash, uint64 reviewUnlock);
    event Reviewed(bytes32 indexed peerIdHash, address reviewer, bool approve, uint256 approveCount, uint256 rejectCount);
    event SlashSettled(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, address treasury);
    event SlashCancelled(bytes32 indexed peerIdHash, bytes32 evidenceHash, bool proposerForfeited, bool challengerForfeited);
    event ReviewerPaymentSkipped(bytes32 indexed peerIdHash, address reviewer, uint256 amount);

    /// @dev Every function that sends ETH is guarded. Checks-effects-interactions
    /// is the primary defence; this is the second one.
    modifier nonReentrant() {
        require(!entered, "reentrant");
        entered = true;
        _;
        entered = false;
    }

    constructor(
        address[] memory proposers_,
        uint256 proposerThreshold_,
        address[] memory reviewers_,
        uint256 reviewerThreshold_,
        uint64 disputeWindow_,
        uint64 reviewWindow_,
        uint256 slashBond_,
        uint256 challengeBond_,
        uint256 reviewerBond_
    ) {
        require(proposers_.length > 0, "proposers");
        require(proposerThreshold_ > 0 && proposerThreshold_ <= proposers_.length, "proposer threshold");
        for (uint256 i = 0; i < proposers_.length; i++) {
            address a = proposers_[i];
            require(a != address(0) && !isProposer[a], "proposer");
            isProposer[a] = true;
            proposers.push(a);
        }
        if (reviewers_.length > 0) {
            require(reviewerThreshold_ > 0 && reviewerThreshold_ <= reviewers_.length, "reviewer threshold");
            for (uint256 i = 0; i < reviewers_.length; i++) {
                address a = reviewers_[i];
                require(a != address(0) && !isReviewer[a], "reviewer");
                isReviewer[a] = true;
                reviewers.push(a);
            }
        } else {
            require(reviewerThreshold_ == 0, "reviewer threshold");
        }
        proposerThreshold = proposerThreshold_;
        reviewerThreshold = reviewerThreshold_;
        disputeWindow = disputeWindow_;
        reviewWindow = reviewWindow_;
        slashBond = slashBond_;
        challengeBond = challengeBond_;
        reviewerBond = reviewerBond_;
    }

    function lock(bytes32 peerIdHash, uint64 lockUntil) external payable {
        require(msg.value > 0, "units");
        require(lockUntil > block.timestamp, "lockUntil");
        Bond storage b = bonds[peerIdHash];
        require(b.state == IDLE, "slashed");
        b.units += msg.value;
        b.lockUntil = lockUntil;
        emit Locked(peerIdHash, b.units, lockUntil);
    }

    function withdraw(bytes32 peerIdHash) external nonReentrant {
        Bond storage b = bonds[peerIdHash];
        require(b.state == IDLE, "slashed");
        require(b.lockUntil != 0 && block.timestamp >= b.lockUntil, "locked");
        uint256 amount = b.units;
        delete bonds[peerIdHash];
        (bool ok, ) = msg.sender.call{value: amount}("");
        require(ok, "transfer");
        emit Withdrawn(peerIdHash, amount);
    }

    /// @notice Open a slash or add a proposer approval. No new evidence while a round is live.
    function slash(bytes32 peerIdHash, uint256 amount, bytes32 evidenceHash) external payable {
        require(isProposer[msg.sender], "proposer only");
        require(evidenceHash != bytes32(0), "evidence");
        Bond storage b = bonds[peerIdHash];
        require(b.state == IDLE || b.state == PENDING, "slash in progress");

        if (b.state == IDLE) {
            require(b.units > 0, "no bond");
            require(msg.value == slashBond, "slash bond");
            uint256 taken = amount >= b.units ? b.units : amount;
            b.state = PENDING;
            b.pendingAmount = taken;
            b.pendingEvidence = evidenceHash;
            b.pendingUnlock = uint64(block.timestamp + disputeWindow);
            b.slashBondHeld = msg.value;
            b.proposer = msg.sender;
            emit SlashProposed(peerIdHash, taken, evidenceHash, b.pendingUnlock);
        } else {
            require(msg.value == 0, "slash bond");
            require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        }

        require(!approvedBy[peerIdHash][msg.sender], "already approved");
        approvedBy[peerIdHash][msg.sender] = true;
        b.approvals += 1;
        emit SlashApproved(peerIdHash, msg.sender, b.approvals);
    }

    /// @notice Bond a challenge to a pending slash and open the review round.
    function challenge(bytes32 peerIdHash, bytes32 evidenceHash) external payable {
        Bond storage b = bonds[peerIdHash];
        require(b.state == PENDING, "no pending slash");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        require(msg.value == challengeBond, "challenge bond");
        require(reviewers.length > 0, "no reviewers");

        b.state = CHALLENGED;
        b.challengeBondHeld = msg.value;
        b.challenger = msg.sender;
        b.reviewUnlock = uint64(block.timestamp + reviewWindow);
        emit Challenged(peerIdHash, msg.sender, evidenceHash, b.reviewUnlock);
    }

    /// @notice One vote per reviewer. Approving upholds the slash. The vote carries
    /// the reviewer bond: the side that loses the verdict forfeits it.
    function review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        require(isReviewer[msg.sender], "not reviewer");
        Bond storage b = bonds[peerIdHash];
        require(b.state == CHALLENGED, "not under review");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        require(reviewVote[peerIdHash][msg.sender] == 0, "already reviewed");
        require(block.timestamp < b.reviewUnlock, "review closed");
        require(approve ? b.reviewApprove < reviewerThreshold : b.reviewReject < reviewerThreshold, "decided");
        require(msg.value == reviewerBond, "reviewer bond");

        reviewVote[peerIdHash][msg.sender] = approve ? 1 : 2;
        reviewStake[peerIdHash][msg.sender] = msg.value;
        if (approve) b.reviewApprove += 1;
        else b.reviewReject += 1;
        emit Reviewed(peerIdHash, msg.sender, approve, b.reviewApprove, b.reviewReject);
    }

    /// @notice Move an unchallenged slash that reached the proposer threshold.
    function settle(bytes32 peerIdHash) external nonReentrant {
        Bond storage b = bonds[peerIdHash];
        require(b.state == PENDING, "challenge pending");
        require(b.approvals >= proposerThreshold, "threshold not met");
        require(block.timestamp >= b.pendingUnlock, "window open");

        uint256 amount = b.pendingAmount;
        bytes32 evidence = b.pendingEvidence;
        uint256 bond = b.slashBondHeld;
        address treasury = proposers[0];

        b.state = SETTLED;
        b.units -= amount;
        b.slashBondHeld = 0;

        _pay(treasury, amount);
        _pay(treasury, bond);
        emit SlashSettled(peerIdHash, amount, evidence, treasury);
    }

    /// @notice Decide a challenged slash: reviewer quorum, or a lapsed round cancels.
    function adjudicate(bytes32 peerIdHash) external nonReentrant {
        Bond storage b = bonds[peerIdHash];
        require(b.state == CHALLENGED, "not under review");
        bytes32 evidence = b.pendingEvidence;

        bool upheld = b.reviewApprove >= reviewerThreshold;
        bool rejected = b.reviewReject >= reviewerThreshold;
        bool lapsed = block.timestamp >= b.reviewUnlock;

        if (!upheld && !rejected && !lapsed) revert("review pending");

        // Snapshot everything the payouts need.
        uint256 amount = b.pendingAmount;
        uint256 challengeBondHeld = b.challengeBondHeld;
        uint256 slashBondHeld = b.slashBondHeld;
        address challenger = b.challenger;
        address proposer = b.proposer;
        address treasury = proposers[0];

        // Effects first: plan reviewer payouts (this zeroes every stake it reads),
        // then close the state machine. No external call happens before both.
        (address[] memory to, uint256[] memory owed) = _planReviewerPayouts(peerIdHash, upheld, rejected, treasury);
        if (upheld) {
            b.state = SETTLED;
            b.units -= amount;
        } else {
            b.state = IDLE;
        }
        _resetPending(b, peerIdHash);

        // Interactions.
        for (uint256 i = 0; i < to.length; i++) {
            // A reviewer that reverts on receive cannot block the settlement; its
            // share stays in the contract and the event records it.
            (bool paid, ) = to[i].call{value: owed[i]}("");
            if (!paid) emit ReviewerPaymentSkipped(peerIdHash, to[i], owed[i]);
        }

        if (upheld) {
            _pay(treasury, amount);
            _pay(treasury, challengeBondHeld);
            _pay(proposer, slashBondHeld);
            emit SlashSettled(peerIdHash, amount, evidence, treasury);
            return;
        }

        _pay(challenger, challengeBondHeld);
        if (rejected) {
            // The proposal was wrong: the proposer bond is forfeited.
            _pay(treasury, slashBondHeld);
        } else {
            // Nobody decided: both bonds return (fail open for the bond holder).
            _pay(proposer, slashBondHeld);
        }
        emit SlashCancelled(peerIdHash, evidence, rejected, !rejected);
    }

    function lockOf(bytes32 peerIdHash)
        external
        view
        returns (uint256 units, uint64 lockUntil, bool slashed, bytes32 evidenceHash)
    {
        Bond storage b = bonds[peerIdHash];
        evidenceHash = (b.state == PENDING || b.state == CHALLENGED) ? b.pendingEvidence : bytes32(0);
        return (b.units, b.lockUntil, b.state != IDLE, evidenceHash);
    }

    function approvalsOf(bytes32 peerIdHash) external view returns (uint256 approvals, uint256 required) {
        return (bonds[peerIdHash].approvals, proposerThreshold);
    }

    /// @notice ETH this contract still owes for one bond: its locked units, the
    /// held proposer and challenge bonds, and the reviewer stakes for that round.
    /// `pendingAmount` is deliberately not added: a pending slash is a claim
    /// against `units`, not a separate pot, and adding it double counts.
    /// Scenario 26 sums this over every bond and compares it to the balance, so a
    /// double payment or a leak on any path shows up as one number.
    function accountedFor(bytes32 peerIdHash) external view returns (uint256 total) {
        Bond storage b = bonds[peerIdHash];
        total = b.units + b.slashBondHeld + b.challengeBondHeld;
        for (uint256 i = 0; i < reviewers.length; i++) {
            total += reviewStake[peerIdHash][reviewers[i]];
        }
    }

    function verdictOf(bytes32 peerIdHash)
        external
        view
        returns (uint8 state, uint256 approvals, uint256 reviewApprove, uint256 reviewReject)
    {
        Bond storage b = bonds[peerIdHash];
        return (b.state, b.approvals, b.reviewApprove, b.reviewReject);
    }

    /// @notice Zero every reviewer stake and return who is owed what.
    /// Nobody is paid inside this loop, so the state is already final when the
    /// first external call happens.
    function _planReviewerPayouts(bytes32 peerIdHash, bool upholdWon, bool rejectWon, address treasury)
        private
        returns (address[] memory to, uint256[] memory owed)
    {
        uint256 n = reviewers.length;
        to = new address[](n * 2);
        owed = new uint256[](n * 2);
        uint256 k = 0;
        for (uint256 i = 0; i < n; i++) {
            address r = reviewers[i];
            uint256 stake = reviewStake[peerIdHash][r];
            if (stake == 0) continue;
            reviewStake[peerIdHash][r] = 0;
            bool votedApprove = reviewVote[peerIdHash][r] == 1;
            bool won = upholdWon ? votedApprove : (rejectWon ? !votedApprove : true);
            to[k] = won ? r : treasury;
            owed[k] = stake;
            k += 1;
        }
        // Trim to the used length so the caller does not pay zero amounts.
        assembly {
            mstore(to, k)
            mstore(owed, k)
        }
    }

    function _resetPending(Bond storage b, bytes32 peerIdHash) private {
        b.pendingAmount = 0;
        b.pendingEvidence = bytes32(0);
        b.pendingUnlock = 0;
        b.reviewUnlock = 0;
        b.approvals = 0;
        b.reviewApprove = 0;
        b.reviewReject = 0;
        b.slashBondHeld = 0;
        b.challengeBondHeld = 0;
        b.challenger = address(0);
        b.proposer = address(0);
        for (uint256 i = 0; i < proposers.length; i++) {
            approvedBy[peerIdHash][proposers[i]] = false;
        }
        for (uint256 i = 0; i < reviewers.length; i++) {
            reviewVote[peerIdHash][reviewers[i]] = 0;
        }
    }

    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "transfer");
    }
}
