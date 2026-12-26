pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Bytes} from "@openzeppelin/contracts/utils/Bytes.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {RiskEscrow} from "../src/RiskEscrow.sol";
import {Halo2Verifier} from "../src/Halo2Verifier.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {ValidationRegistry} from "../src/erc8004/ValidationRegistry.sol";

contract RiskEscrowTest is Test {
    MockUSDC token;
    RiskEscrow escrow;
    IdentityRegistry identity;
    ValidationRegistry registry;
    address buyer = makeAddr("buyer");
    address provider = makeAddr("provider");
    address other = makeAddr("unrelated");
    uint256 agentId;
    uint256 deadline;
    uint256 constant PRICE = 10_000;
    bytes32 constant REQUEST = keccak256("order");
    bytes proof;
    uint256[] instances;
    bytes32 inputsHash;
    bytes32 packetHash;

    function setUp() public {
        identity = new IdentityRegistry();
        token = new MockUSDC(identity);
        vm.prank(provider);
        agentId = identity.register("urn:veripay:escrow");
        registry = new ValidationRegistry(identity, address(new Halo2Verifier()));
        escrow = new RiskEscrow(token, registry);
        token.mint(buyer, 3 * PRICE);
        vm.prank(buyer);
        token.approve(address(escrow), 3 * PRICE);
        string memory digest = vm.replace(vm.toString(sha256(bytes(vm.readFile("src/Halo2Verifier.sol")))), "0x", "");
        bytes memory packet = vm.parseBytes(vm.readFile(string.concat("../zkml-service/artifacts/by-verifier/", digest, "/calldata.hex")));
        packetHash = keccak256(packet);
        (proof, instances) = abi.decode(Bytes.slice(packet, 4), (bytes, uint256[]));
        uint256[12] memory inputs;
        for (uint256 index; index < 12; ++index) inputs[index] = instances[index];
        inputsHash = keccak256(abi.encode(inputs));
        deadline = block.timestamp + 120;
    }

    function _fund(bytes32 requestId) private returns (bytes32) {
        vm.prank(buyer);
        return escrow.fund(requestId, agentId, provider, PRICE, deadline, inputsHash);
    }

    function _check(bytes32 orderId, RiskEscrow.Status expected, uint256 buyerUnits, uint256 lockedUnits, uint256 paidUnits)
        private view
    {
        (,,,,,, RiskEscrow.Status actual) = escrow.orders(orderId);
        assertEq(uint256(actual), uint256(expected));
        assertEq(token.balanceOf(buyer), buyerUnits * PRICE);
        assertEq(token.balanceOf(address(escrow)), lockedUnits * PRICE);
        assertEq(token.balanceOf(provider), paidUnits * PRICE);
        assertEq(buyerUnits + lockedUnits + paidUnits, 3);
    }

    function testReleaseOnlyAfterBoundHalo2Proof() public {
        bytes32 orderId = _fund(REQUEST);
        _check(orderId, RiskEscrow.Status.Funded, 2, 1, 0);
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.Released, 2, 0, 1);
        (bool exists, bool valid, uint256 gasUsed, bytes32 recorded) =
            registry.validations(agentId, address(escrow), orderId);
        assertTrue(exists && valid);
        assertGt(gasUsed, 100_000);
        assertEq(recorded, packetHash);
        vm.expectRevert(RiskEscrow.NotFunded.selector);
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        vm.warp(deadline);
        vm.expectRevert(RiskEscrow.NotFunded.selector);
        escrow.refundExpired(orderId);
        _check(orderId, RiskEscrow.Status.Released, 2, 0, 1);
    }

    function testMutatedProofRefundsBuyerExactlyOnce() public {
        bytes32 orderId = _fund(REQUEST);
        proof[0] ^= 0x01;
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.InvalidProof, 3, 0, 0);
        (bool exists, bool valid,, bytes32 digest) = registry.validations(agentId, address(escrow), orderId);
        assertTrue(exists && !valid);
        assertNotEq(digest, packetHash);
        vm.expectRevert(RiskEscrow.OrderAlreadyUsed.selector);
        _fund(REQUEST);
        vm.expectRevert(RiskEscrow.NotFunded.selector);
        escrow.refundExpired(orderId);
    }

    function testValidProofForOtherInputsRefundsBeforeVerification() public {
        inputsHash = keccak256("another request");
        bytes32 orderId = _fund(REQUEST);
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.InputMismatch, 3, 0, 0);
        (bool exists,,,) = registry.validations(agentId, address(escrow), orderId);
        assertFalse(exists);
    }

    function testChangedLogitCannotReleaseFunds() public {
        bytes32 orderId = _fund(REQUEST);
        instances[13] ^= 1;
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.InvalidProof, 3, 0, 0);
    }

    function testTimeoutRefundAtExactBoundaryPaysOnlyBuyer() public {
        bytes32 orderId = _fund(REQUEST);
        vm.warp(deadline - 1);
        vm.expectRevert(RiskEscrow.TooEarly.selector);
        escrow.refundExpired(orderId);
        vm.warp(deadline);
        vm.expectRevert(RiskEscrow.DeadlineReached.selector);
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        vm.prank(other);
        escrow.refundExpired(orderId);
        _check(orderId, RiskEscrow.Status.Expired, 3, 0, 0);
        assertEq(token.balanceOf(other), 0);
        vm.expectRevert(RiskEscrow.NotFunded.selector);
        escrow.refundExpired(orderId);
    }

    function testOnlyPinnedProviderCanResolveEvenAfterWalletChange() public {
        bytes32 orderId = _fund(REQUEST);
        vm.prank(provider);
        identity.setAgentWallet(agentId, other);
        vm.prank(other);
        identity.acceptAgentWallet(agentId);
        vm.expectRevert(RiskEscrow.WrongProvider.selector);
        vm.prank(other);
        escrow.submit(orderId, "", instances);
        vm.expectRevert(RiskEscrow.WrongProvider.selector);
        vm.prank(buyer);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.Funded, 2, 1, 0);
        vm.prank(provider);
        escrow.submit(orderId, proof, instances);
        _check(orderId, RiskEscrow.Status.Released, 2, 0, 1);
    }

    function testParallelOrdersAndMalformedSubmissionsStayIsolated() public {
        bytes32 first = _fund(REQUEST);
        bytes32 second = _fund(keccak256("second"));
        _check(second, RiskEscrow.Status.Funded, 1, 2, 0);
        vm.prank(provider);
        escrow.submit(first, proof, new uint256[](0));
        _check(first, RiskEscrow.Status.InputMismatch, 2, 1, 0);
        vm.prank(provider);
        escrow.submit(second, hex"00", instances);
        _check(second, RiskEscrow.Status.InvalidProof, 3, 0, 0);
    }

    function testInvalidTermsAndWrongRecipientCannotLockFunds() public {
        vm.startPrank(buyer);
        vm.expectRevert(RiskEscrow.InvalidTerms.selector);
        escrow.fund(REQUEST, agentId, provider, PRICE, block.timestamp, inputsHash);
        vm.expectRevert(RiskEscrow.InvalidTerms.selector);
        escrow.fund(REQUEST, agentId, provider, 0, deadline, inputsHash);
        vm.expectRevert(RiskEscrow.WrongProvider.selector);
        escrow.fund(REQUEST, agentId, other, PRICE, deadline, inputsHash);
        vm.expectRevert(RiskEscrow.WrongProvider.selector);
        escrow.fund(REQUEST, agentId + 1, provider, PRICE, deadline, inputsHash);
        vm.stopPrank();
        _check(escrow.orderIdFor(buyer, REQUEST), RiskEscrow.Status.None, 3, 0, 0);
    }

    function testFundingFailureRollsBackAndOrderIdsAreBuyerScoped() public {
        bytes32 orderId = escrow.orderIdFor(buyer, REQUEST);
        assertNotEq(orderId, escrow.orderIdFor(other, REQUEST));
        vm.prank(buyer);
        token.approve(address(escrow), 0);
        vm.expectRevert(abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(escrow), 0, PRICE));
        _fund(REQUEST);
        _check(orderId, RiskEscrow.Status.None, 3, 0, 0);
    }

    function testRejectsNonLocalDeployment() public {
        vm.chainId(84532);
        vm.expectRevert(RiskEscrow.LocalOnly.selector);
        new RiskEscrow(token, registry);
    }
}
