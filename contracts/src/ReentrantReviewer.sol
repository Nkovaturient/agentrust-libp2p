// SPDX-License-Identifier: MIT
pragma solidity >=0.8.24 <0.10.0;

interface IStakeLock {
    function review(bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable;
    function adjudicate(bytes32 peerIdHash) external;
}

/**
 * ReentrantReviewer — a hostile reviewer, used only by scenario 26.
 *
 * It votes on whichever lock it is told to, remembers that lock and round, and
 * on the ETH it receives during settlement it calls `adjudicate` again. If the
 * lock pays before clearing state, the nested call repays this contract. The
 * scenario asserts: the nested call fails, this contract is paid exactly one
 * bond, and an unrelated bond in the same lock is untouched.
 */
contract ReentrantReviewer {
    address public activeLock;
    bytes32 public activeHash;
    bool public attempted;
    bool public reentrySucceeded;
    uint256 public received;
    uint256 public calls;

    function vote(address lock, bytes32 peerIdHash, bytes32 evidenceHash, bool approve) external payable {
        activeLock = lock;
        activeHash = peerIdHash;
        IStakeLock(lock).review{value: msg.value}(peerIdHash, evidenceHash, approve);
    }

    receive() external payable {
        received += msg.value;
        calls += 1;
        if (attempted || activeLock == address(0)) return;
        attempted = true;
        (bool ok, ) = activeLock.call(abi.encodeWithSignature("adjudicate(bytes32)", activeHash));
        reentrySucceeded = ok;
    }
}
