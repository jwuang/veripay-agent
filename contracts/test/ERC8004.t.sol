// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {DeployLocal} from "../script/DeployLocal.s.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";

contract ERC8004Test is Test {
    IdentityRegistry private identity;
    address private owner = makeAddr("owner");
    address private payee = makeAddr("payee");
    address private nextOwner = makeAddr("next-owner");
    uint256 private agentId;
    string private constant URI = "urn:veripay:test-provider";

    function setUp() public {
        identity = new IdentityRegistry();
        vm.prank(owner);
        agentId = identity.register(URI);
    }

    function testRegistersERC721AndResolvesOwnerPayee() public view {
        assertEq(identity.ownerOf(agentId), owner);
        assertEq(identity.tokenURI(agentId), URI);
        assertTrue(identity.supportsInterface(0x80ac58cd));
        _assertWallet(owner, agentId, true);
        _assertWallet(payee, 0, false);
    }

    function testWalletChangesOnlyWhenProposedPayeeAccepts() public {
        vm.prank(owner);
        identity.setAgentWallet(agentId, payee);
        _assertWallet(owner, agentId, true);
        _assertWallet(payee, 0, false);

        vm.prank(nextOwner);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.NotProposedWallet.selector, agentId));
        identity.acceptAgentWallet(agentId);

        vm.prank(payee);
        identity.acceptAgentWallet(agentId);
        assertEq(identity.pendingAgentWallet(agentId), address(0));
        _assertWallet(owner, 0, false);
        _assertWallet(payee, agentId, true);
    }

    function testNonOwnerCannotSetWallet() public {
        vm.prank(payee);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.NotAgentOwner.selector, agentId));
        identity.setAgentWallet(agentId, payee);
        _assertWallet(owner, agentId, true);
    }

    function testTwoRegistrationsCannotShareWallet() public {
        vm.startPrank(owner);
        uint256 second = identity.register(URI);
        assertNotEq(second, agentId);
        assertEq(identity.ownerOf(second), owner);
        assertEq(identity.agentWallet(second), address(0));
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.WalletAlreadyBound.selector, owner));
        identity.setAgentWallet(second, owner);
        identity.setAgentWallet(agentId, address(0));
        identity.setAgentWallet(second, owner);
        vm.stopPrank();
        _assertWallet(owner, second, true);
    }

    function testAcceptanceRechecksWalletUniqueness() public {
        vm.prank(owner);
        identity.setAgentWallet(agentId, payee);
        vm.startPrank(payee);
        uint256 second = identity.register(URI);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.WalletAlreadyBound.selector, payee));
        identity.acceptAgentWallet(agentId);
        vm.stopPrank();
        _assertWallet(owner, agentId, true);
        _assertWallet(payee, second, true);
    }

    function testTransferClearsVerifiedAndPendingWallets() public {
        vm.startPrank(owner);
        identity.setAgentWallet(agentId, payee);
        identity.transferFrom(owner, nextOwner, agentId);
        vm.stopPrank();

        assertEq(identity.ownerOf(agentId), nextOwner);
        assertEq(identity.agentWallet(agentId), address(0));
        assertEq(identity.pendingAgentWallet(agentId), address(0));
        _assertWallet(owner, 0, false);
        vm.prank(payee);
        vm.expectRevert(abi.encodeWithSelector(IdentityRegistry.NotProposedWallet.selector, agentId));
        identity.acceptAgentWallet(agentId);
        vm.prank(nextOwner);
        identity.setAgentWallet(agentId, nextOwner);
        _assertWallet(nextOwner, agentId, true);
    }

    function testDeployScriptRejectsAnotherChainBeforeBroadcast() public {
        DeployLocal deploy = new DeployLocal();
        vm.chainId(84532);
        vm.expectRevert(abi.encodeWithSelector(DeployLocal.LocalChainOnly.selector, 84532));
        deploy.run();
    }

    function _assertWallet(address wallet, uint256 expectedId, bool expectedExists) private view {
        (uint256 foundId, string memory uri, bool exists) = identity.getAgentByWallet(wallet);
        assertEq(foundId, expectedId);
        assertEq(uri, expectedExists ? URI : "");
        assertEq(exists, expectedExists);
    }
}
