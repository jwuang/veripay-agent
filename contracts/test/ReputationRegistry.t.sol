// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {ReputationRegistry} from "../src/erc8004/ReputationRegistry.sol";

contract ReputationRegistryTest is Test {
    bytes32 private constant PAYMENT = keccak256("test-payment-ref");

    IdentityRegistry private identity;
    ReputationRegistry private reputation;
    address private owner = makeAddr("owner");
    address private wallet = makeAddr("wallet");
    address private reviewer = makeAddr("reviewer");
    uint256 private agentId;

    function setUp() public {
        identity = new IdentityRegistry();
        reputation = new ReputationRegistry(identity);
        vm.startPrank(owner);
        agentId = identity.register("urn:veripay:test-provider");
        identity.setAgentWallet(agentId, wallet);
        vm.stopPrank();
        vm.prank(wallet);
        identity.acceptAgentWallet(agentId);
    }

    function testIndependentReviewersProduceCountAndIntegerAverage() public {
        _assertSummary(0, 0);
        vm.expectEmit(true, true, true, true, address(reputation));
        emit ReputationRegistry.FeedbackSubmitted(agentId, reviewer, 100, "verified", PAYMENT);
        vm.prank(reviewer);
        reputation.submitFeedback(agentId, 100, "verified", PAYMENT);
        vm.prank(makeAddr("second-reviewer"));
        reputation.submitFeedback(agentId, 1, "rejected", PAYMENT);
        _assertSummary(2, 50);
    }

    function testOwnerCannotRateOwnAgent() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(ReputationRegistry.SelfFeedback.selector, agentId));
        reputation.submitFeedback(agentId, 100, "self", PAYMENT);
        _assertSummary(0, 0);
    }

    function testVerifiedWalletCannotRateOwnAgent() public {
        assertNotEq(owner, wallet);
        vm.prank(wallet);
        vm.expectRevert(abi.encodeWithSelector(ReputationRegistry.SelfFeedback.selector, agentId));
        reputation.submitFeedback(agentId, 100, "self", PAYMENT);
        _assertSummary(0, 0);
    }

    function testSameReviewerCannotReusePaymentReference() public {
        vm.startPrank(reviewer);
        reputation.submitFeedback(agentId, 0, "rejected", PAYMENT);
        vm.expectRevert(
            abi.encodeWithSelector(ReputationRegistry.DuplicateFeedback.selector, agentId, reviewer, PAYMENT)
        );
        reputation.submitFeedback(agentId, 100, "repeat", PAYMENT);
        vm.stopPrank();
        _assertSummary(1, 0);
    }

    function testRejectsOutOfRangeScoreAndEmptyReference() public {
        vm.startPrank(reviewer);
        vm.expectRevert(abi.encodeWithSelector(ReputationRegistry.InvalidScore.selector, 101));
        reputation.submitFeedback(agentId, 101, "invalid", PAYMENT);
        vm.expectRevert(ReputationRegistry.InvalidPaymentRef.selector);
        reputation.submitFeedback(agentId, 100, "invalid", bytes32(0));
        vm.stopPrank();
        _assertSummary(0, 0);
    }

    function testNonexistentAgentCannotBeRated() public {
        vm.prank(reviewer);
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, agentId + 1));
        reputation.submitFeedback(agentId + 1, 100, "unknown", PAYMENT);
    }

    function _assertSummary(uint256 expectedCount, uint256 expectedAverage) private view {
        (uint256 count, uint256 average) = reputation.getReputationSummary(agentId);
        assertEq(count, expectedCount);
        assertEq(average, expectedAverage);
    }
}
