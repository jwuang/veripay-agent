// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Halo2Verifier} from "./Halo2Verifier.sol";

interface IValidationRecorder {
    function recordValidation(
        address validator,
        uint256 agentId,
        bytes32 requestHash,
        bool valid,
        uint256 gasUsed,
        bytes32 calldataHash
    ) external;
}

contract ZkValidationHook {
    address public immutable verifier;
    IValidationRecorder public immutable registry;

    error InvalidVerifier(address verifier);
    error UnexpectedVerifierSelector();

    constructor(address verifier_, IValidationRecorder registry_) {
        if (verifier_.code.length == 0) revert InvalidVerifier(verifier_);
        verifier = verifier_;
        registry = registry_;
    }

    function verifyAndRecord(uint256 agentId, bytes32 requestHash, bytes calldata ezklCalldata)
        external
        returns (bool valid)
    {
        if (ezklCalldata.length < 4 || bytes4(ezklCalldata[:4]) != Halo2Verifier.verifyProof.selector) {
            revert UnexpectedVerifierSelector();
        }

        uint256 beforeCall = gasleft();
        (bool ok, bytes memory output) = verifier.staticcall(ezklCalldata);
        uint256 gasUsed = beforeCall - gasleft();

        // Accept only a successful call with the canonical ABI encoding of true.
        valid = ok && output.length == 32 && abi.decode(output, (uint256)) == 1;
        registry.recordValidation(msg.sender, agentId, requestHash, valid, gasUsed, keccak256(ezklCalldata));
    }
}
