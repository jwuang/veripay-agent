// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IValidationRecorder, ZkValidationHook} from "../ZkValidationHook.sol";
import {IdentityRegistry} from "./IdentityRegistry.sol";

contract ValidationRegistry is IValidationRecorder {
    struct Validation {
        bool exists;
        bool valid;
        uint256 gasUsed;
        bytes32 calldataHash;
    }

    IdentityRegistry public immutable identity;
    ZkValidationHook public immutable hook;

    // A third party's validation cannot prevent the client recording its own result.
    mapping(uint256 => mapping(address => mapping(bytes32 => Validation))) public validations;

    error OnlyVerificationHook();
    error InvalidRequestHash();
    error ValidationAlreadyRecorded(uint256 agentId, address validator, bytes32 requestHash);

    event ValidationRecorded(uint256 indexed agentId, bytes32 indexed requestHash, bool valid, uint256 gasUsed);
    event ValidationEvidence(
        uint256 indexed agentId, bytes32 indexed requestHash, address indexed validator, bytes32 calldataHash
    );

    constructor(IdentityRegistry identity_, address verifier) {
        identity = identity_;
        hook = new ZkValidationHook(verifier, this);
    }

    function recordValidation(
        address validator,
        uint256 agentId,
        bytes32 requestHash,
        bool valid,
        uint256 gasUsed,
        bytes32 calldataHash
    ) external {
        if (msg.sender != address(hook)) revert OnlyVerificationHook();
        if (requestHash == bytes32(0)) revert InvalidRequestHash();
        identity.ownerOf(agentId);
        if (validations[agentId][validator][requestHash].exists) {
            revert ValidationAlreadyRecorded(agentId, validator, requestHash);
        }
        validations[agentId][validator][requestHash] = Validation(true, valid, gasUsed, calldataHash);
        emit ValidationRecorded(agentId, requestHash, valid, gasUsed);
        emit ValidationEvidence(agentId, requestHash, validator, calldataHash);
    }
}
