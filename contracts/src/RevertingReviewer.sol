// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

interface IStakeLockReview {
    function review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable;
}

/**
 * RevertingReviewer — used only by scenario 26.
 *
 * It votes on the winning side, then its receive() reverts, so the lock's
 * payout to it fails. The scenario asserts the settlement still completes, its
 * share stays in the lock (balance - accounted == one reviewer bond), and no
 * other bond is touched.
 */
contract RevertingReviewer {
    function vote(address lock, bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        IStakeLockReview(lock).review{value: msg.value}(peerIdHash, evidenceHash, approve);
    }

    receive() external payable {
        revert("reverting reviewer");
    }
}
