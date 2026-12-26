// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IdentityRegistry} from "./IdentityRegistry.sol";

import {MockUSDC} from "../MockUSDC.sol";

/// @notice One rating per settled authorization in the configured payment token.
contract ReputationRegistry {
    struct Summary {
        uint256 count;
        uint256 total;
    }

    IdentityRegistry public immutable identity;
    mapping(uint256 => Summary) private _summaries;
    MockUSDC public immutable paymentToken;
    mapping(bytes32 => bool) public feedbackUsed;

    error InvalidPaymentToken();
    error FeedbackUnavailable();
    error SelfFeedback(uint256 agentId);
    error InvalidScore(uint8 score);
    error InvalidPaymentRef();
    error DuplicateFeedback(uint256 agentId, address reviewer, bytes32 paymentRef);

    event FeedbackSubmitted(
        uint256 indexed agentId, address indexed reviewer, uint8 score, string tag, bytes32 indexed paymentRef
    );

    constructor(IdentityRegistry identity_, MockUSDC token_) {
        // Base Sepolia is proof-only. Never count unverified feedback there.
        if (address(token_) == address(0)) {
            if (block.chainid != 84532) revert InvalidPaymentToken();
        } else if (address(token_).code.length == 0 || token_.identity() != identity_) {
            revert InvalidPaymentToken();
        }
        identity = identity_;
        paymentToken = token_;
    }

    function submitFeedback(uint256 agentId, uint8 score, string calldata tag, bytes32 paymentRef) external {
        if (msg.sender == identity.ownerOf(agentId) || msg.sender == identity.agentWallet(agentId)) {
            revert SelfFeedback(agentId);
        }
        if (score > 100) revert InvalidScore(score);
        if (address(paymentToken) == address(0)) revert FeedbackUnavailable();
        (address payer,, uint256 paidAgent, uint256 amount) = paymentToken.payments(paymentRef);
        if (paymentRef == bytes32(0) || payer != msg.sender || paidAgent != agentId || amount == 0) {
            revert InvalidPaymentRef();
        }
        if (feedbackUsed[paymentRef]) revert DuplicateFeedback(agentId, msg.sender, paymentRef);

        feedbackUsed[paymentRef] = true;
        Summary storage summary = _summaries[agentId];
        summary.count += 1;
        summary.total += score;
        emit FeedbackSubmitted(agentId, msg.sender, score, tag, paymentRef);
    }

    function getReputationSummary(uint256 agentId) external view returns (uint256 count, uint256 averageScore) {
        identity.ownerOf(agentId);
        Summary storage summary = _summaries[agentId];
        count = summary.count;
        return (count, count == 0 ? 0 : summary.total / count);
    }
}
