// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {ReputationRegistry} from "../src/erc8004/ReputationRegistry.sol";

contract ReputationRegistryTest is Test {
    bytes32 private constant PAYMENT = keccak256("test-payment-ref");

    IdentityRegistry private identity;
    ReputationRegistry private reputation;
    MockUSDC private token;
    uint256 private constant PRICE = 10_000;
    uint256 private ownerKey;
    uint256 private reviewerKey;
    uint256 private otherKey;
    address private owner;
    address private other;
    address private wallet = makeAddr("wallet");
    address private reviewer;
    uint256 private agentId;

    function setUp() public {
        identity = new IdentityRegistry();
        token = new MockUSDC(identity);
        reputation = new ReputationRegistry(identity, token);
        (owner, ownerKey) = makeAddrAndKey("owner");
        (reviewer, reviewerKey) = makeAddrAndKey("reviewer");
        (other, otherKey) = makeAddrAndKey("second-reviewer");
        token.mint(reviewer, 5 * PRICE);
        token.mint(other, PRICE);
        token.mint(owner, PRICE);
        vm.warp(1_700_000_000);
        vm.startPrank(owner);
        agentId = identity.register("urn:veripay:test-provider");
        identity.setAgentWallet(agentId, wallet);
        vm.stopPrank();
        vm.prank(wallet);
        identity.acceptAgentWallet(agentId);
    }

    function testIndependentReviewersProduceCountAndIntegerAverage() public {
        bytes32 first = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        bytes32 second = _pay(otherKey, wallet, PRICE, PAYMENT);
        assertNotEq(first, second);
        _assertSummary(0, 0);
        vm.expectEmit(true, true, true, true, address(reputation));
        emit ReputationRegistry.FeedbackSubmitted(agentId, reviewer, 100, "verified", first);
        vm.prank(reviewer);
        reputation.submitFeedback(agentId, 100, "verified", first);
        vm.prank(other);
        reputation.submitFeedback(agentId, 1, "rejected", second);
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
        bytes32 ref = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        vm.startPrank(reviewer);
        reputation.submitFeedback(agentId, 0, "rejected", ref);
        vm.expectRevert(
            abi.encodeWithSelector(ReputationRegistry.DuplicateFeedback.selector, agentId, reviewer, ref)
        );
        reputation.submitFeedback(agentId, 100, "repeat", ref);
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

    function testUnpaidOrWrongPayerCannotRate() public {
        _reject(reviewer, agentId, PAYMENT);
        bytes32 ref = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        _reject(other, agentId, ref);
        vm.prank(reviewer);
        reputation.submitFeedback(agentId, 0, "rejected", ref);
        assertTrue(reputation.feedbackUsed(ref));
        _assertSummary(1, 0);
    }

    function testAuthorizationAloneCannotRateAndTwoRealPaymentsCan() public {
        bytes32 first = _digest(reviewer, wallet, PRICE, PAYMENT);
        _reject(reviewer, agentId, first);
        assertEq(_pay(reviewerKey, wallet, PRICE, PAYMENT), first);
        bytes32 second = _pay(reviewerKey, wallet, PRICE, keccak256("another payment"));
        assertNotEq(first, second);
        vm.startPrank(reviewer);
        reputation.submitFeedback(agentId, 25, "first", first);
        reputation.submitFeedback(agentId, 75, "second", second);
        vm.stopPrank();
        _assertSummary(2, 50);
    }

    function testSelfTransferDoesNotCreateEvidenceEvenAfterWalletRotation() public {
        vm.prank(owner);
        identity.setAgentWallet(agentId, reviewer);
        vm.prank(reviewer);
        identity.acceptAgentWallet(agentId);
        bytes32 ref = _pay(reviewerKey, reviewer, PRICE, PAYMENT);
        assertEq(token.balanceOf(reviewer), 5 * PRICE);
        vm.prank(owner);
        identity.setAgentWallet(agentId, wallet);
        vm.prank(wallet);
        identity.acceptAgentWallet(agentId);
        _reject(reviewer, agentId, ref);
    }

    function testOnlySettledAuthorizationCreatesEvidence() public {
        vm.prank(reviewer);
        token.transfer(wallet, PRICE);
        _reject(reviewer, agentId, PAYMENT);
        _reject(reviewer, agentId, _pay(reviewerKey, wallet, 0, PAYMENT));
        _assertSummary(0, 0);
    }

    function testInsufficientBalanceCreatesNoEvidence() public {
        bytes32 ref = _digest(reviewer, wallet, 10 * PRICE, PAYMENT);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(reviewerKey, ref);
        vm.expectRevert(abi.encodeWithSignature(
            "ERC20InsufficientBalance(address,uint256,uint256)", reviewer, 5 * PRICE, 10 * PRICE
        ));
        token.transferWithAuthorization(reviewer, wallet, 10 * PRICE, 0, block.timestamp + 120, PAYMENT, v, r, s);
        assertFalse(token.authorizationState(reviewer, PAYMENT));
        _reject(reviewer, agentId, ref);
    }

    function testPaymentCannotFollowWalletToDifferentAgent() public {
        bytes32 ref = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        address replacement = makeAddr("replacement");
        vm.prank(owner);
        identity.setAgentWallet(agentId, replacement);
        vm.prank(replacement);
        identity.acceptAgentWallet(agentId);
        vm.prank(wallet);
        uint256 nextId = identity.register("urn:next");
        _reject(reviewer, nextId, ref);
        vm.prank(reviewer);
        reputation.submitFeedback(agentId, 90, "original", ref);
        _assertSummary(1, 90);
    }

    function testPaymentBeforeRegistrationCannotBeClaimedLater() public {
        bytes32 ref = _pay(reviewerKey, other, PRICE, PAYMENT);
        vm.prank(other);
        uint256 newId = identity.register("urn:new");
        _reject(reviewer, newId, ref);
    }

    function testOwnerCannotPayThenTransferIdentityToRate() public {
        bytes32 ref = _pay(ownerKey, wallet, PRICE, PAYMENT);
        vm.prank(owner);
        identity.transferFrom(owner, other, agentId);
        _reject(owner, agentId, ref);
    }

    function testBuyerWhoNowOwnsTheAgentCannotRateIt() public {
        bytes32 ref = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        vm.prank(owner);
        identity.transferFrom(owner, reviewer, agentId);
        vm.expectRevert(abi.encodeWithSelector(ReputationRegistry.SelfFeedback.selector, agentId));
        vm.prank(reviewer);
        reputation.submitFeedback(agentId, 100, "self", ref);
        assertFalse(reputation.feedbackUsed(ref));
    }

    function testWrongTokenAndMissingLocalTokenAreRejected() public {
        IdentityRegistry different = new IdentityRegistry();
        vm.expectRevert(ReputationRegistry.InvalidPaymentToken.selector);
        new ReputationRegistry(different, token);
        vm.expectRevert(ReputationRegistry.InvalidPaymentToken.selector);
        new ReputationRegistry(identity, MockUSDC(address(0)));
        ReputationRegistry otherRegistry = new ReputationRegistry(identity, new MockUSDC(identity));
        bytes32 ref = _pay(reviewerKey, wallet, PRICE, PAYMENT);
        vm.expectRevert(ReputationRegistry.InvalidPaymentRef.selector);
        vm.prank(reviewer);
        otherRegistry.submitFeedback(agentId, 100, "wrong token", ref);
    }

    function testProofOnlyDeploymentRejectsFeedback() public {
        vm.chainId(84532);
        ReputationRegistry proofOnly = new ReputationRegistry(identity, MockUSDC(address(0)));
        vm.expectRevert(ReputationRegistry.FeedbackUnavailable.selector);
        vm.prank(reviewer);
        proofOnly.submitFeedback(agentId, 100, "no token", PAYMENT);
    }

    function _reject(address sender, uint256 id, bytes32 ref) private {
        vm.expectRevert(ReputationRegistry.InvalidPaymentRef.selector);
        vm.prank(sender);
        reputation.submitFeedback(id, 100, "unverified", ref);
        assertFalse(reputation.feedbackUsed(ref));
    }

    function _digest(address from, address to, uint256 amount, bytes32 nonce) private view returns (bytes32) {
        bytes32 message = keccak256(abi.encode(
            token.TRANSFER_WITH_AUTHORIZATION_TYPEHASH(), from, to, amount, 0, block.timestamp + 120, nonce
        ));
        return keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), message));
    }

    function _pay(uint256 key, address to, uint256 amount, bytes32 nonce) private returns (bytes32 ref) {
        address from = vm.addr(key);
        ref = _digest(from, to, amount, nonce);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, ref);
        token.transferWithAuthorization(from, to, amount, 0, block.timestamp + 120, nonce, v, r, s);
    }

    function _assertSummary(uint256 expectedCount, uint256 expectedAverage) private view {
        (uint256 count, uint256 average) = reputation.getReputationSummary(agentId);
        assertEq(count, expectedCount);
        assertEq(average, expectedAverage);
    }
}
