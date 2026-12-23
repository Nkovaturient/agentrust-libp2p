// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

interface IStakeLockAny {
    function review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable;
    function adjudicate(bytes32 peerIdHash) external;
}

/**
 * ReenterOnVoteReviewer — used only by scenario 26.
 *
 * It votes on the side that will lose, and whenever it receives ETH (the refund
 * on a lapsed round, where its bond comes back) it tries to reenter both
 * `adjudicate` and a second `review` with the opposite vote, before the round
 * could be counted. The scenario asserts both attempts are refused and the
 * refund happened exactly once. On a decided round the losing side is never
 * paid, so there is no callback at all — also asserted by the scenario.
 */
contract ReenterOnVoteReviewer {
    address public activeLock;
    bytes32 public activeHash;
    bytes32 public activeEvidence;
    bool public votedApprove;

    bool public attempted;
    bool public adjudicateReentryOk;
    bool public reviewReentryOk;
    uint256 public received;
    uint256 public calls;

    function vote(address lock, bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        activeLock = lock;
        activeHash = peerIdHash;
        activeEvidence = evidenceHash;
        votedApprove = approve;
        IStakeLockAny(lock).review{value: msg.value}(peerIdHash, evidenceHash, approve);
    }

    receive() external payable {
        received += msg.value;
        calls += 1;
        if (attempted) return;
        attempted = true;
        (bool a, ) = activeLock.call(abi.encodeWithSignature("adjudicate(bytes32)", activeHash));
        adjudicateReentryOk = a;
        (bool b, ) = activeLock.call(
            abi.encodeWithSignature("review(bytes32,bytes32,bool)", activeHash, activeEvidence, !votedApprove)
        );
        reviewReentryOk = b;
    }
}
