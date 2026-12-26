// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";

import {IdentityRegistry} from "./erc8004/IdentityRegistry.sol";

/// @notice Local Anvil test asset. The relayer pays ETH gas, the authorizer pays tokens.
contract MockUSDC is ERC20, EIP712, Ownable {
    bytes32 public constant TRANSFER_WITH_AUTHORIZATION_TYPEHASH = keccak256(
        "TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)"
    );

    struct Payment {
        address payer;
        address payee;
        uint256 agentId;
        uint256 amount;
    }

    IdentityRegistry public immutable identity;
    mapping(address => mapping(bytes32 => bool)) public authorizationState;
    mapping(bytes32 => Payment) public payments;

    event PaymentRecorded(
        bytes32 indexed paymentRef, uint256 indexed agentId, address indexed payer,
        address payee, uint256 amount, bytes32 nonce
    );

    error LocalChainOnly(uint256 chainId);
    error AuthorizationNotYetValid();
    error AuthorizationExpired();
    error AuthorizationAlreadyUsed(address authorizer, bytes32 nonce);
    error InvalidAuthorizationSigner();

    event AuthorizationUsed(address indexed authorizer, bytes32 indexed nonce);

    constructor(IdentityRegistry identity_) ERC20("MockUSDC", "mUSDC") EIP712("MockUSDC", "2") Ownable(msg.sender) {
        if (block.chainid != 31337) revert LocalChainOnly(block.chainid);
        require(address(identity_).code.length > 0, "Missing identity registry");
        identity = identity_;
    }

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 value) external onlyOwner {
        _mint(to, value);
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function transferWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        if (block.timestamp <= validAfter) revert AuthorizationNotYetValid();
        if (block.timestamp >= validBefore) revert AuthorizationExpired();
        if (authorizationState[from][nonce]) revert AuthorizationAlreadyUsed(from, nonce);

        bytes32 message = keccak256(
            abi.encode(TRANSFER_WITH_AUTHORIZATION_TYPEHASH, from, to, value, validAfter, validBefore, nonce)
        );
        bytes32 paymentRef = _hashTypedDataV4(message);
        if (ECDSA.recover(paymentRef, v, r, s) != from) revert InvalidAuthorizationSigner();

        authorizationState[from][nonce] = true;
        emit AuthorizationUsed(from, nonce);
        _transfer(from, to, value);
        _recordPayment(paymentRef, from, to, value, nonce);
    }

    // A signed authorization becomes evidence only once the transfer succeeds.
    // Snapshot the agent before the wallet can be reassigned to another identity.
    function _recordPayment(bytes32 paymentRef, address payer, address payee, uint256 amount, bytes32 nonce) private {
        if (amount == 0 || payer == payee) return;
        uint256 agentId = identity.agentByWallet(payee);
        if (agentId == 0 || identity.ownerOf(agentId) == payer) return;
        payments[paymentRef] = Payment(payer, payee, agentId, amount);
        emit PaymentRecorded(paymentRef, agentId, payer, payee, amount, nonce);
    }
}
