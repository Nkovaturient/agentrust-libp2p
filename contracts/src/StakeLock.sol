// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

/**
 * StakeLock — a slashable bond with bonded proposals, bonded challenges, a
 * two-level review, and a bounded appeal window.
 *
 * One bond per Peer ID hash (sha256 of the libp2p Peer ID string, computed
 * off-chain). A holder locks ETH until `lockUntil`. A proposer set opens a slash
 * with an evidence hash and a proposer bond; anything else may challenge it with
 * a challenge bond; a reviewer set decides.
 *
 * Escalation: when the first reviewer set reaches a verdict that is not
 * unanimous (both sides have at least one vote) and a second set exists, the
 * round moves to the second set instead of settling. A 2-of-3 capture that is
 * split therefore cannot settle by itself.
 *
 * Appeal: an upheld verdict does not move funds immediately when `appealWindow`
 * is non-zero. Anyone may appeal inside the window with `appealBond`, which
 * reopens the round in the second reviewer set. Without an appeal, `finalize`
 * pays out after `finalAt`.
 *
 * Registry and draw: when `drawSize > 0` the second reviewer set is not chosen
 * at deployment. Anyone may `join` the registry with their own bond, and when a
 * split verdict escalates (or an appeal reopens the round) `drawSize` members
 * are drawn from the registry, seeded by the round's own recorded state. A
 * static `reviewers2` set stays available when the registry is too small.
 *
 * States: 0 IDLE, 1 PENDING, 2 CHALLENGED, 3 SETTLED, 4 ESCALATED, 5 APPEALABLE.
 *
 * The contract binds `evidenceHash` and records who attested. It cannot judge
 * the evidence. Deliberately absent: access control on lock/withdraw, evidence
 * validation, reviewer staking beyond the flat bond, and a fair split of
 * proceeds (they go to proposers[0]).
 * See docs/SCENARIO-21-DESIGN.md, docs/SCENARIO-24-DESIGN.md, docs/SCENARIO-27-DESIGN.md.
 */
contract StakeLock {
    uint8 private constant IDLE = 0;
    uint8 private constant PENDING = 1;
    uint8 private constant CHALLENGED = 2;
    uint8 private constant SETTLED = 3;
    uint8 private constant ESCALATED = 4;
    uint8 private constant APPEALABLE = 5;

    struct Bond {
        uint256 units;          // wei currently bonded
        uint64 lockUntil;       // unix seconds
        uint8 state;
        uint256 pendingAmount;
        bytes32 pendingEvidence;
        uint64 pendingUnlock;   // end of the unchallenged dispute window
        uint64 reviewUnlock;    // end of the current review round
        uint64 finalAt;         // end of the appeal window
        uint256 approvals;      // proposer approvals
        uint256 reviewApprove;
        uint256 reviewReject;
        uint256 slashBondHeld;
        uint256 challengeBondHeld;
        uint256 appealBondHeld;
        address challenger;
        address proposer;
        address appellant;
        bool appealed;
    }

    address[] public proposers;
    mapping(address => bool) public isProposer;
    address[] public reviewers;
    mapping(address => bool) public isReviewer;
    address[] public reviewers2;
    mapping(address => bool) public isReviewer2;

    address[] public registry;
    mapping(address => uint256) public registryStake;
    mapping(bytes32 => address[]) private drawn;
    mapping(bytes32 => mapping(address => bool)) private isDrawn;

    uint256 public immutable proposerThreshold;
    uint256 public immutable reviewerThreshold;
    uint256 public immutable reviewer2Threshold;
    uint64 public immutable disputeWindow;
    uint64 public immutable reviewWindow;
    uint64 public immutable appealWindow;
    uint256 public immutable slashBond;
    uint256 public immutable challengeBond;
    uint256 public immutable reviewerBond;
    uint256 public immutable appealBond;
    uint256 public immutable drawSize;
    uint256 public immutable posthocThreshold;

    bool private entered;

    mapping(bytes32 => Bond) private bonds;
    mapping(bytes32 => mapping(address => bool)) private approvedBy;
    mapping(bytes32 => mapping(address => uint8)) private reviewVote;   // 1 approve, 2 reject
    mapping(bytes32 => mapping(address => uint256)) private reviewStake;

    event Locked(bytes32 indexed peerIdHash, uint256 units, uint64 lockUntil);
    event Withdrawn(bytes32 indexed peerIdHash, uint256 units);
    event SlashProposed(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, uint64 unlockAt);
    event SlashApproved(bytes32 indexed peerIdHash, address proposer, uint256 approvals);
    event Challenged(bytes32 indexed peerIdHash, address challenger, bytes32 evidenceHash, uint64 reviewUnlock);
    event Reviewed(bytes32 indexed peerIdHash, address reviewer, bool approve, uint256 approveCount, uint256 rejectCount);
    event Escalated(bytes32 indexed peerIdHash, bytes32 evidenceHash, uint64 reviewUnlock);
    event AppealOpened(bytes32 indexed peerIdHash, address appellant, uint256 bond);
    event SlashSettled(bytes32 indexed peerIdHash, uint256 amount, bytes32 evidenceHash, address treasury);
    event SlashCancelled(bytes32 indexed peerIdHash, bytes32 evidenceHash, bool proposerForfeited, bool challengerForfeited);
    event ReviewerPaymentSkipped(bytes32 indexed peerIdHash, address reviewer, uint256 amount);
    event VerdictScheduled(bytes32 indexed peerIdHash, uint64 finalAt);
    event ReviewerJoined(address indexed reviewer, uint256 stake);
    event ReviewerLeft(address indexed reviewer, uint256 stake);
    event SecondSetDrawn(bytes32 indexed peerIdHash, address[] members);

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
        address[] memory reviewers2_,
        uint256 reviewer2Threshold_,
        uint64 disputeWindow_,
        uint64 reviewWindow_,
        uint64 appealWindow_,
        uint256 slashBond_,
        uint256 challengeBond_,
        uint256 reviewerBond_,
        uint256 appealBond_,
        uint256 drawSize_,
        uint256 posthocThreshold_
    ) {
        require(proposers_.length > 0, "proposers");
        require(proposerThreshold_ > 0 && proposerThreshold_ <= proposers_.length, "proposer threshold");
        for (uint256 i = 0; i < proposers_.length; i++) {
            address a = proposers_[i];
            require(a != address(0) && !isProposer[a], "proposer");
            isProposer[a] = true;
            proposers.push(a);
        }
        _setReviewers(reviewers_, reviewerThreshold_, reviewers, isReviewer, false);
        _setReviewers(reviewers2_, reviewer2Threshold_, reviewers2, isReviewer2, true);

        proposerThreshold = proposerThreshold_;
        reviewerThreshold = reviewerThreshold_;
        reviewer2Threshold = reviewer2Threshold_;
        disputeWindow = disputeWindow_;
        reviewWindow = reviewWindow_;
        appealWindow = appealWindow_;
        slashBond = slashBond_;
        challengeBond = challengeBond_;
        reviewerBond = reviewerBond_;
        appealBond = appealBond_;
        require(drawSize_ == 0 || (posthocThreshold_ > 0 && posthocThreshold_ <= drawSize_), "posthoc threshold");
        drawSize = drawSize_;
        posthocThreshold = posthocThreshold_;
    }

    /// @notice Join the reviewer registry with your own bond. Draws for future
    /// rounds may pick you; a draw already recorded is not changed by leaving.
    function join() external payable {
        require(drawSize > 0, "no registry");
        require(msg.value > 0, "registry bond");
        require(registryStake[msg.sender] == 0, "already joined");
        registryStake[msg.sender] = msg.value;
        registry.push(msg.sender);
        emit ReviewerJoined(msg.sender, msg.value);
    }

    /// @notice Leave the registry and take the bond back.
    function leave() external nonReentrant {
        uint256 amount = registryStake[msg.sender];
        require(amount > 0, "not joined");
        registryStake[msg.sender] = 0;
        uint256 last = registry.length - 1;
        for (uint256 i = 0; i <= last; i++) {
            if (registry[i] == msg.sender) {
                registry[i] = registry[last];
                registry.pop();
                break;
            }
        }
        _pay(msg.sender, amount);
        emit ReviewerLeft(msg.sender, amount);
    }

    function registrySize() external view returns (uint256) {
        return registry.length;
    }

    function drawnOf(bytes32 peerIdHash) external view returns (address[] memory) {
        return drawn[peerIdHash];
    }

    function _setReviewers(
        address[] memory list,
        uint256 threshold_,
        address[] storage set,
        mapping(address => bool) storage member,
        bool second
    ) private {
        if (list.length == 0) {
            if (second) require(threshold_ == 0, "reviewer2 threshold");
            else require(threshold_ == 0, "reviewer threshold");
            return;
        }
        require(threshold_ > 0 && threshold_ <= list.length, "reviewer threshold");
        for (uint256 i = 0; i < list.length; i++) {
            address a = list[i];
            require(a != address(0) && !member[a], "reviewer");
            member[a] = true;
            set.push(a);
        }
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

    /// @notice First reviewer set vote. Approving upholds the slash.
    function review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        _review(peerIdHash, evidenceHash, approve, false);
    }

    /// @notice Second reviewer set vote, after escalation or an appeal.
    function review2(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        _review(peerIdHash, evidenceHash, approve, true);
    }

    function _review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve, bool second) private {
        require(
            second ? (isReviewer2[msg.sender] || isDrawn[peerIdHash][msg.sender]) : isReviewer[msg.sender],
            "not reviewer"
        );
        Bond storage b = bonds[peerIdHash];
        require(b.state == (second ? ESCALATED : CHALLENGED), "not under review");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        require(block.timestamp < b.reviewUnlock, "review closed");
        require(reviewVote[peerIdHash][msg.sender] == 0, "already reviewed");
        uint256 threshold = second ? _secondThreshold(peerIdHash) : reviewerThreshold;
        require(approve ? b.reviewApprove < threshold : b.reviewReject < threshold, "decided");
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

    /// @notice Decide a challenged slash: quorum, escalation on a split, or lapse.
    function adjudicate(bytes32 peerIdHash) external nonReentrant {
        Bond storage b = bonds[peerIdHash];
        uint8 st = b.state;
        require(st == CHALLENGED || st == ESCALATED, "not under review");
        bytes32 evidence = b.pendingEvidence;

        bool firstLevel = st == CHALLENGED;
        uint256 threshold = firstLevel ? reviewerThreshold : _secondThreshold(peerIdHash);
        bool upheld = b.reviewApprove >= threshold;
        bool rejected = b.reviewReject >= threshold;
        bool lapsed = block.timestamp >= b.reviewUnlock;

        if (!upheld && !rejected && !lapsed) revert("review pending");

        // A first-level verdict that is not unanimous escalates instead of settling.
        if (firstLevel && (upheld || rejected) && b.reviewApprove > 0 && b.reviewReject > 0 && _hasSecondSet()) {
            _refundReviewers(peerIdHash);
            _resetReview(b, peerIdHash);
            _maybeDraw(peerIdHash, evidence);
            b.state = ESCALATED;
            b.reviewUnlock = uint64(block.timestamp + reviewWindow);
            emit Escalated(peerIdHash, evidence, b.reviewUnlock);
            return;
        }

        if (upheld) {
            _recordReviewerVerdict(peerIdHash, true, proposers[0]);
            // Hold the money for the appeal window when one is configured.
            if (appealWindow > 0 && !b.appealed) {
                b.state = APPEALABLE;
                b.finalAt = uint64(block.timestamp + appealWindow);
                emit VerdictScheduled(peerIdHash, b.finalAt);
                return;
            }
            _settleUpheld(b, peerIdHash, evidence);
            return;
        }

        // Rejected or lapsed: the bond is live again.
        if (rejected) _recordReviewerVerdict(peerIdHash, false, proposers[0]);
        else _refundReviewers(peerIdHash);
        _cancel(b, peerIdHash, evidence, rejected);
    }

    /// @notice Appeal an upheld verdict inside the appeal window.
    function appeal(bytes32 peerIdHash, bytes32 evidenceHash) external payable {
        Bond storage b = bonds[peerIdHash];
        require(b.state == APPEALABLE, "not appealable");
        require(block.timestamp < b.finalAt, "appeal window closed");
        require(b.pendingEvidence == evidenceHash, "evidence mismatch");
        require(msg.value == appealBond, "appeal bond");
        require(_hasSecondSet(), "no second reviewers");

        b.appealBondHeld = msg.value;
        b.appellant = msg.sender;
        b.appealed = true;
        _resetReview(b, peerIdHash);
        _maybeDraw(peerIdHash, evidenceHash);
        b.state = ESCALATED;
        b.reviewUnlock = uint64(block.timestamp + reviewWindow);
        emit AppealOpened(peerIdHash, msg.sender, msg.value);
    }

    /// @notice Finalize an upheld verdict once the appeal window has passed.
    function finalize(bytes32 peerIdHash) external nonReentrant {
        Bond storage b = bonds[peerIdHash];
        require(b.state == APPEALABLE, "not appealable");
        require(block.timestamp >= b.finalAt, "appeal window open");
        _settleUpheld(b, peerIdHash, b.pendingEvidence);
    }

    function lockOf(bytes32 peerIdHash)
        external
        view
        returns (uint256 units, uint64 lockUntil, bool slashed, bytes32 evidenceHash)
    {
        Bond storage b = bonds[peerIdHash];
        evidenceHash = (b.state == PENDING || b.state == CHALLENGED || b.state == ESCALATED || b.state == APPEALABLE)
            ? b.pendingEvidence
            : bytes32(0);
        return (b.units, b.lockUntil, b.state != IDLE, evidenceHash);
    }

    function approvalsOf(bytes32 peerIdHash) external view returns (uint256 approvals, uint256 required) {
        return (bonds[peerIdHash].approvals, proposerThreshold);
    }

    /// @notice ETH this contract still owes for one bond: locked units, held
    /// proposer/challenge/appeal bonds, and reviewer stakes. `pendingAmount` is
    /// not added because a pending slash is a claim against `units`.
    function accountedFor(bytes32 peerIdHash) external view returns (uint256 total) {
        Bond storage b = bonds[peerIdHash];
        total = b.units + b.slashBondHeld + b.challengeBondHeld + b.appealBondHeld;
        for (uint256 i = 0; i < reviewers.length; i++) {
            total += reviewStake[peerIdHash][reviewers[i]];
        }
        for (uint256 i = 0; i < reviewers2.length; i++) {
            total += reviewStake[peerIdHash][reviewers2[i]];
        }
        address[] storage set2 = drawn[peerIdHash];
        for (uint256 i = 0; i < set2.length; i++) {
            address r = set2[i];
            if (isReviewer2[r] || isReviewer[r]) continue;
            total += reviewStake[peerIdHash][r];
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

    // ── internals ──────────────────────────────────────────────────────────

    function _settleUpheld(Bond storage b, bytes32 peerIdHash, bytes32 evidence) private {
        uint256 amount = b.pendingAmount;
        uint256 challengeBondHeld = b.challengeBondHeld;
        uint256 slashBondHeld = b.slashBondHeld;
        uint256 appealBondHeld = b.appealBondHeld;
        address proposer = b.proposer;
        address treasury = proposers[0];

        b.state = SETTLED;
        b.units -= amount;
        _resetPending(b, peerIdHash);

        if (appealBondHeld > 0) _pay(treasury, appealBondHeld); // a failed appeal forfeits its bond
        _pay(treasury, amount);
        _pay(treasury, challengeBondHeld);
        _pay(proposer, slashBondHeld);
        emit SlashSettled(peerIdHash, amount, evidence, treasury);
    }

    function _cancel(Bond storage b, bytes32 peerIdHash, bytes32 evidence, bool rejected) private {
        uint256 challengeBondHeld = b.challengeBondHeld;
        uint256 slashBondHeld = b.slashBondHeld;
        uint256 appealBondHeld = b.appealBondHeld;
        address challenger = b.challenger;
        address proposer = b.proposer;
        address appellant = b.appellant;
        address treasury = proposers[0];

        b.state = IDLE;
        _resetPending(b, peerIdHash);

        _pay(challenger, challengeBondHeld);
        _pay(appellant, appealBondHeld);
        if (rejected) _pay(treasury, slashBondHeld);
        else _pay(proposer, slashBondHeld);
        emit SlashCancelled(peerIdHash, evidence, rejected, !rejected);
    }

    /// @notice Zero every reviewer stake and return who is owed what.
    function _planReviewerPayouts(bytes32 peerIdHash, bool upholdWon, bool rejectWon, address treasury)
        private
        returns (address[] memory to, uint256[] memory owed)
    {
        uint256 n = reviewers.length + reviewers2.length + drawn[peerIdHash].length;
        to = new address[](n + 1);
        owed = new uint256[](n + 1);
        uint256 k = 0;
        k = _collect(reviewers, peerIdHash, upholdWon, rejectWon, treasury, to, owed, k);
        k = _collect(reviewers2, peerIdHash, upholdWon, rejectWon, treasury, to, owed, k);
        k = _collect(drawn[peerIdHash], peerIdHash, upholdWon, rejectWon, treasury, to, owed, k);
        assembly {
            mstore(to, k)
            mstore(owed, k)
        }
    }

    function _collect(
        address[] storage set,
        bytes32 peerIdHash,
        bool upholdWon,
        bool rejectWon,
        address treasury,
        address[] memory to,
        uint256[] memory owed,
        uint256 k
    ) private returns (uint256) {
        for (uint256 i = 0; i < set.length; i++) {
            address r = set[i];
            uint256 stake = reviewStake[peerIdHash][r];
            if (stake == 0) continue;
            reviewStake[peerIdHash][r] = 0;
            bool votedApprove = reviewVote[peerIdHash][r] == 1;
            bool won = upholdWon ? votedApprove : (rejectWon ? !votedApprove : true);
            to[k] = won ? r : treasury;
            owed[k] = stake;
            k += 1;
        }
        return k;
    }

    function _recordReviewerVerdict(bytes32 peerIdHash, bool upheld, address treasury) private {
        (address[] memory to, uint256[] memory owed) = _planReviewerPayouts(
            peerIdHash,
            upheld,
            !upheld,
            treasury
        );
        for (uint256 i = 0; i < to.length; i++) {
            if (owed[i] == 0) continue;
            (bool paid, ) = to[i].call{value: owed[i]}("");
            if (!paid) emit ReviewerPaymentSkipped(peerIdHash, to[i], owed[i]);
        }
    }

    function _refundReviewers(bytes32 peerIdHash) private {
        for (uint256 i = 0; i < reviewers.length; i++) {
            address r = reviewers[i];
            uint256 stake = reviewStake[peerIdHash][r];
            if (stake == 0) continue;
            reviewStake[peerIdHash][r] = 0;
            (bool ok, ) = r.call{value: stake}("");
            if (!ok) emit ReviewerPaymentSkipped(peerIdHash, r, stake);
        }
        for (uint256 i = 0; i < reviewers2.length; i++) {
            address r = reviewers2[i];
            uint256 stake = reviewStake[peerIdHash][r];
            if (stake == 0) continue;
            reviewStake[peerIdHash][r] = 0;
            (bool ok, ) = r.call{value: stake}("");
            if (!ok) emit ReviewerPaymentSkipped(peerIdHash, r, stake);
        }
        address[] storage set2 = drawn[peerIdHash];
        for (uint256 i = 0; i < set2.length; i++) {
            address r = set2[i];
            uint256 stake = reviewStake[peerIdHash][r];
            if (stake == 0) continue;
            reviewStake[peerIdHash][r] = 0;
            (bool ok, ) = r.call{value: stake}("");
            if (!ok) emit ReviewerPaymentSkipped(peerIdHash, r, stake);
        }
    }

    function _resetReview(Bond storage b, bytes32 peerIdHash) private {
        b.reviewApprove = 0;
        b.reviewReject = 0;
        for (uint256 i = 0; i < reviewers.length; i++) reviewVote[peerIdHash][reviewers[i]] = 0;
        for (uint256 i = 0; i < reviewers2.length; i++) reviewVote[peerIdHash][reviewers2[i]] = 0;
        address[] storage set2 = drawn[peerIdHash];
        for (uint256 i = 0; i < set2.length; i++) reviewVote[peerIdHash][set2[i]] = 0;
    }

    function _resetPending(Bond storage b, bytes32 peerIdHash) private {
        b.pendingAmount = 0;
        b.pendingEvidence = bytes32(0);
        b.pendingUnlock = 0;
        b.reviewUnlock = 0;
        b.finalAt = 0;
        b.approvals = 0;
        b.reviewApprove = 0;
        b.reviewReject = 0;
        b.slashBondHeld = 0;
        b.challengeBondHeld = 0;
        b.appealBondHeld = 0;
        b.challenger = address(0);
        b.proposer = address(0);
        b.appellant = address(0);
        b.appealed = false;
        for (uint256 i = 0; i < proposers.length; i++) approvedBy[peerIdHash][proposers[i]] = false;
        for (uint256 i = 0; i < reviewers.length; i++) reviewVote[peerIdHash][reviewers[i]] = 0;
        for (uint256 i = 0; i < reviewers2.length; i++) reviewVote[peerIdHash][reviewers2[i]] = 0;
        address[] storage set2 = drawn[peerIdHash];
        for (uint256 i = 0; i < set2.length; i++) {
            address r = set2[i];
            reviewVote[peerIdHash][r] = 0;
            isDrawn[peerIdHash][r] = false;
        }
        delete drawn[peerIdHash];
    }

    function _hasSecondSet() private view returns (bool) {
        if (reviewers2.length > 0) return true;
        return drawSize > 0 && registry.length >= drawSize;
    }

    function _secondThreshold(bytes32 peerIdHash) private view returns (uint256) {
        return drawn[peerIdHash].length > 0 ? posthocThreshold : reviewer2Threshold;
    }

    /// @notice Draw the second set from the live registry after the verdict.
    /// The seed is the round's own recorded state plus the block's prevrandao
    /// and timestamp, so no member picks who reviews this dispute.
    function _maybeDraw(bytes32 peerIdHash, bytes32 evidence) private {
        if (drawSize == 0 || registry.length < drawSize) return;
        address[] storage out = drawn[peerIdHash];
        if (out.length > 0) return;
        uint256 n = registry.length;
        uint256[] memory idx = new uint256[](n);
        for (uint256 i = 0; i < n; i++) idx[i] = i;
        uint256 seed = uint256(keccak256(abi.encode(peerIdHash, evidence, block.prevrandao, block.timestamp)));
        for (uint256 i = 0; i < drawSize; i++) {
            seed = uint256(keccak256(abi.encode(seed, i)));
            uint256 j = i + (seed % (n - i));
            (idx[i], idx[j]) = (idx[j], idx[i]);
            address member = registry[idx[i]];
            out.push(member);
            isDrawn[peerIdHash][member] = true;
        }
        emit SecondSetDrawn(peerIdHash, out);
    }

    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = to.call{value: amount}("");
        require(ok, "transfer");
    }
}
