// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {MockUSDC} from "../src/MockUSDC.sol";

contract MockUSDCTest is Test {
    struct Authorization {
        address from;
        address to;
        uint256 value;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 nonce;
    }

    struct Signature {
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    uint256 private constant PRICE = 10_000;
    uint256 private constant CLIENT_BALANCE = 100_000;
    uint256 private constant VALID_AFTER = 1_700_000_000;
    uint256 private constant VALID_BEFORE = VALID_AFTER + 60;
    bytes32 private constant NONCE = keccak256("phase3-authorization-test");

    IdentityRegistry private identity;
    MockUSDC private token;
    address private client;
    address private server;
    address private relayer;
    uint256 private clientKey;

    function setUp() public {
        (client, clientKey) = makeAddrAndKey("test-client");
        server = makeAddr("test-server");
        relayer = makeAddr("test-relayer");
        identity = new IdentityRegistry();
        token = new MockUSDC(identity);
        token.mint(client, CLIENT_BALANCE);
        vm.warp(VALID_AFTER + 1);
    }

    function testRelayerSettlesAndConservesExactBalances() public {
        assertEq(token.decimals(), 6);
        assertEq(token.DOMAIN_SEPARATOR(), _domain(block.chainid, address(token)));
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        uint256 beforeClient = token.balanceOf(client);
        uint256 beforeServer = token.balanceOf(server);
        uint256 beforeSupply = token.totalSupply();
        assertEq(token.allowance(client, relayer), 0);
        assertFalse(token.authorizationState(client, a.nonce));

        vm.expectEmit(true, true, false, true, address(token));
        emit MockUSDC.AuthorizationUsed(client, a.nonce);
        _relay(a, sig);

        assertEq(token.balanceOf(client), beforeClient - PRICE);
        assertEq(token.balanceOf(server), beforeServer + PRICE);
        assertEq(token.totalSupply(), beforeSupply);
        assertEq(token.balanceOf(relayer), 0);
        assertEq(token.allowance(client, relayer), 0);
        assertTrue(token.authorizationState(client, a.nonce));
    }

    function testReplayRevertsAndDoesNotMoveBalancesAgain() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        _relay(a, sig);
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.AuthorizationAlreadyUsed.selector, client, a.nonce));
        _relay(a, sig);
        assertEq(token.balanceOf(client), CLIENT_BALANCE - PRICE);
        assertEq(token.balanceOf(server), PRICE);
    }

    function testDifferentAuthorizersCanUseTheSameNonce() public {
        Authorization memory a = _authorization();
        _relay(a, _sign(a, clientKey, block.chainid, address(token)));
        (address second, uint256 secondKey) = makeAddrAndKey("second-client");
        token.mint(second, PRICE);
        a.from = second;
        _relay(a, _sign(a, secondKey, block.chainid, address(token)));
        assertTrue(token.authorizationState(second, a.nonce));
        assertEq(token.balanceOf(second), 0);
        assertEq(token.balanceOf(server), 2 * PRICE);
    }

    function testChangedAmountRevertsWithoutConsumingNonce() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        a.value += 1;
        vm.expectRevert(MockUSDC.InvalidAuthorizationSigner.selector);
        _relay(a, sig);
        _assertNoTransfer();
    }

    function testChangedRecipientRevertsWithoutConsumingNonce() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        a.to = relayer;
        vm.expectRevert(MockUSDC.InvalidAuthorizationSigner.selector);
        _relay(a, sig);
        assertEq(token.balanceOf(relayer), 0);
        _assertNoTransfer();
    }

    function testWrongChainDomainReverts() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, 84532, address(token));
        vm.expectRevert(MockUSDC.InvalidAuthorizationSigner.selector);
        _relay(a, sig);
        _assertNoTransfer();
    }

    function testWrongTokenDomainReverts() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(new MockUSDC(identity)));
        vm.expectRevert(MockUSDC.InvalidAuthorizationSigner.selector);
        _relay(a, sig);
        _assertNoTransfer();
    }

    function testNotValidAtLowerTimeBoundary() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        vm.warp(a.validAfter);
        vm.expectRevert(MockUSDC.AuthorizationNotYetValid.selector);
        _relay(a, sig);
        _assertNoTransfer();
    }

    function testExpiredAtUpperTimeBoundary() public {
        Authorization memory a = _authorization();
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        vm.warp(a.validBefore);
        vm.expectRevert(MockUSDC.AuthorizationExpired.selector);
        _relay(a, sig);
        _assertNoTransfer();
    }

    function testInsufficientBalanceRollsBackNonce() public {
        Authorization memory a = _authorization();
        a.value = CLIENT_BALANCE + 1;
        Signature memory sig = _sign(a, clientKey, block.chainid, address(token));
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientBalance.selector, client, CLIENT_BALANCE, a.value)
        );
        _relay(a, sig);
        _assertNoTransfer();
        token.mint(client, 1);
        _relay(a, sig);
        assertEq(token.balanceOf(server), a.value);
    }

    function testNonOwnerCannotMint() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        token.mint(relayer, PRICE);
    }

    function testLocalAssetCannotDeployOnAnotherChain() public {
        vm.chainId(84532);
        vm.expectRevert(abi.encodeWithSelector(MockUSDC.LocalChainOnly.selector, 84532));
        new MockUSDC(identity);
    }

    function _authorization() private view returns (Authorization memory) {
        return Authorization(client, server, PRICE, VALID_AFTER, VALID_BEFORE, NONCE);
    }

    function _domain(uint256 chainId, address asset) private pure returns (bytes32) {
        return keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("MockUSDC"),
                keccak256("2"),
                chainId,
                asset
            )
        );
    }

    function _sign(Authorization memory a, uint256 key, uint256 chainId, address asset)
        private
        pure
        returns (Signature memory sig)
    {
        bytes32 typeHash = keccak256(
            "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
        );
        bytes32 digest =
            keccak256(abi.encodePacked("\x19\x01", _domain(chainId, asset), keccak256(abi.encode(typeHash, a))));
        (sig.v, sig.r, sig.s) = vm.sign(key, digest);
    }

    function _relay(Authorization memory a, Signature memory sig) private {
        vm.prank(relayer);
        token.transferWithAuthorization(
            a.from, a.to, a.value, a.validAfter, a.validBefore, a.nonce, sig.v, sig.r, sig.s
        );
    }

    function _assertNoTransfer() private view {
        assertEq(token.balanceOf(client), CLIENT_BALANCE);
        assertEq(token.balanceOf(server), 0);
        assertFalse(token.authorizationState(client, NONCE));
    }
}
