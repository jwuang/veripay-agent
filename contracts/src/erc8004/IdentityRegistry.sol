// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {ERC721URIStorage} from "@openzeppelin/contracts/token/ERC721/extensions/ERC721URIStorage.sol";

/// @notice Project-specific ERC-8004 subset with a unique reverse payee lookup.
contract IdentityRegistry is ERC721URIStorage {
    uint256 private _lastAgentId;

    mapping(uint256 => address) public agentWallet;
    mapping(uint256 => address) public pendingAgentWallet;
    mapping(address => uint256) private _agentByWallet;

    error NotAgentOwner(uint256 agentId);
    error NotProposedWallet(uint256 agentId);
    error WalletAlreadyBound(address wallet);

    event Registered(uint256 indexed agentId, string agentURI, address indexed owner);
    event AgentWalletProposed(uint256 indexed agentId, address indexed wallet);
    event AgentWalletChanged(uint256 indexed agentId, address indexed wallet);

    constructor() ERC721("VeriPay Agent", "VPA") {}

    function register(string calldata agentURI) external returns (uint256 agentId) {
        agentId = ++_lastAgentId;
        _mint(msg.sender, agentId);
        _setTokenURI(agentId, agentURI);
        if (_agentByWallet[msg.sender] == 0) _bindWallet(agentId, msg.sender);
        emit Registered(agentId, agentURI, msg.sender);
    }

    function setAgentWallet(uint256 agentId, address wallet) external {
        if (ownerOf(agentId) != msg.sender) revert NotAgentOwner(agentId);
        if (wallet == address(0) || wallet == msg.sender) {
            _bindWallet(agentId, wallet);
        } else {
            _requireWalletAvailable(agentId, wallet);
            pendingAgentWallet[agentId] = wallet;
            emit AgentWalletProposed(agentId, wallet);
        }
    }

    function acceptAgentWallet(uint256 agentId) external {
        if (pendingAgentWallet[agentId] != msg.sender) revert NotProposedWallet(agentId);
        _bindWallet(agentId, msg.sender);
    }

    function getAgentByWallet(address wallet) external view returns (uint256 agentId, string memory uri, bool exists) {
        agentId = _agentByWallet[wallet];
        if (agentId == 0) return (0, "", false);
        return (agentId, tokenURI(agentId), true);
    }

    function _update(address to, uint256 agentId, address auth) internal override returns (address from) {
        from = super._update(to, agentId, auth);
        if (from != address(0) && to != from) _bindWallet(agentId, address(0));
    }

    function _requireWalletAvailable(uint256 agentId, address wallet) private view {
        uint256 existing = _agentByWallet[wallet];
        if (existing != 0 && existing != agentId) revert WalletAlreadyBound(wallet);
    }

    function _bindWallet(uint256 agentId, address wallet) private {
        if (wallet != address(0)) _requireWalletAvailable(agentId, wallet);
        address previous = agentWallet[agentId];
        if (previous != address(0)) delete _agentByWallet[previous];
        agentWallet[agentId] = wallet;
        if (wallet != address(0)) _agentByWallet[wallet] = agentId;
        delete pendingAgentWallet[agentId];
        emit AgentWalletChanged(agentId, wallet);
    }
}
