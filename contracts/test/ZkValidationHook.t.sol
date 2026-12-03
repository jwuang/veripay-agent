// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {Bytes} from "@openzeppelin/contracts/utils/Bytes.sol";
import {IERC721Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";
import {Halo2Verifier} from "../src/Halo2Verifier.sol";
import {ZkValidationHook} from "../src/ZkValidationHook.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {ValidationRegistry} from "../src/erc8004/ValidationRegistry.sol";

contract ZkValidationHookTest is Test {
    bytes32 private constant REQUEST = keccak256("phase3-risk-request");
    // verifyProof(bytes,uint256[]): selector, two ABI head words, proof length, then the proof.
    uint256 private constant FIRST_PROOF_BYTE = 4 + 2 * 32 + 32;

    Halo2Verifier private verifier;
    ValidationRegistry private registry;
    ZkValidationHook private hook;
    uint256 private agentId;
    bytes private fixture;

    function setUp() public {
        IdentityRegistry identity = new IdentityRegistry();
        agentId = identity.register("urn:veripay:test-provider");
        verifier = new Halo2Verifier();
        registry = new ValidationRegistry(identity, address(verifier));
        hook = registry.hook();

        string memory digest = vm.replace(vm.toString(sha256(bytes(vm.readFile("src/Halo2Verifier.sol")))), "0x", "");
        string memory path = string.concat("../zkml-service/artifacts/by-verifier/", digest, "/calldata.hex");
        fixture = vm.parseBytes(vm.readFile(path));
        assertGt(fixture.length, FIRST_PROOF_BYTE);
    }

    function testDirectVerifierAcceptsRealEzklCalldata() public view {
        (bool ok, bytes memory output) = address(verifier).staticcall(fixture);
        assertTrue(ok && output.length == 32 && abi.decode(output, (bool)));
    }

    function testRealEzklCalldataRecordsSuccessAndCostsOver100kGas() public {
        vm.recordLogs();
        assertTrue(hook.verifyAndRecord(agentId, REQUEST, fixture));
        (bool exists, bool valid, uint256 gasUsed, bytes32 calldataHash) =
            registry.validations(agentId, address(this), REQUEST);
        assertTrue(exists && valid);
        assertEq(calldataHash, keccak256(fixture));
        assertGt(gasUsed, 100_000);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertEq(logs[0].emitter, address(registry));
        assertEq(logs[0].topics.length, 3);
        assertEq(logs[0].topics[0], keccak256("ValidationRecorded(uint256,bytes32,bool,uint256)"));
        assertEq(logs[0].topics[1], bytes32(agentId));
        assertEq(logs[0].topics[2], REQUEST);
        assertEq(logs[0].data, abi.encode(true, gasUsed));
        emit log_named_uint("Halo2 staticcall gas (valid proof)", gasUsed);
    }

    function testOneByteMutationIsRejectedByVerifierAndRecordedFalse() public {
        bytes memory changed = fixture;
        changed[FIRST_PROOF_BYTE] ^= 0x01;
        (bool ok, bytes memory output) = address(verifier).staticcall(changed);
        assertFalse(ok && output.length == 32 && abi.decode(output, (bool)));

        assertFalse(hook.verifyAndRecord(agentId, REQUEST, changed));
        (bool exists, bool valid,, bytes32 calldataHash) = registry.validations(agentId, address(this), REQUEST);
        assertTrue(exists);
        assertFalse(valid);
        assertEq(calldataHash, keccak256(changed));
        assertNotEq(calldataHash, keccak256(fixture));
    }

    function testUnchangedProofRejectsChangedPublicInput() public {
        bytes memory changed = fixture;
        // The second ABI head word points to the instance array, relative to the arguments.
        uint256 instancesOffset = abi.decode(Bytes.slice(changed, 36, 68), (uint256));
        uint256 firstInstance = 4 + instancesOffset + 32;
        changed[firstInstance + 31] ^= 0x01;

        (bytes memory originalProof, uint256[] memory originalInputs) =
            abi.decode(Bytes.slice(fixture, 4), (bytes, uint256[]));
        (bytes memory sameProof, uint256[] memory changedInputs) =
            abi.decode(Bytes.slice(changed, 4), (bytes, uint256[]));
        assertEq(sameProof, originalProof);
        originalInputs[0] ^= 1;
        assertEq(changedInputs, originalInputs);

        assertFalse(hook.verifyAndRecord(agentId, REQUEST, changed));
        (bool exists, bool valid, uint256 gasUsed, bytes32 calldataHash) =
            registry.validations(agentId, address(this), REQUEST);
        assertTrue(exists);
        assertFalse(valid);
        assertEq(calldataHash, keccak256(changed));
        assertGt(gasUsed, 100_000);
        emit log_named_uint("Halo2 staticcall gas (changed public input)", gasUsed);
    }

    function testUnknownSelectorCannotCreateARecord() public {
        bytes memory changed = fixture;
        changed[0] ^= 0x01;
        vm.expectRevert(ZkValidationHook.UnexpectedVerifierSelector.selector);
        hook.verifyAndRecord(agentId, REQUEST, changed);
        (bool exists,,,) = registry.validations(agentId, address(this), REQUEST);
        assertFalse(exists);
    }

    function testRegistryRejectsDirectWrites() public {
        vm.expectRevert(ValidationRegistry.OnlyVerificationHook.selector);
        registry.recordValidation(address(this), agentId, REQUEST, true, 100_001, keccak256(fixture));
        (bool exists,,,) = registry.validations(agentId, address(this), REQUEST);
        assertFalse(exists);
    }

    function testRecordCannotBeOverwritten() public {
        assertTrue(hook.verifyAndRecord(agentId, REQUEST, fixture));
        bytes memory changed = fixture;
        changed[FIRST_PROOF_BYTE] ^= 0x01;
        vm.expectRevert(
            abi.encodeWithSelector(
                ValidationRegistry.ValidationAlreadyRecorded.selector, agentId, address(this), REQUEST
            )
        );
        hook.verifyAndRecord(agentId, REQUEST, changed);
        (bool exists, bool valid,, bytes32 calldataHash) = registry.validations(agentId, address(this), REQUEST);
        assertTrue(exists && valid);
        assertEq(calldataHash, keccak256(fixture));
    }

    function testValidatorsHaveSeparateImmutableRecords() public {
        address other = makeAddr("other-validator");
        bytes memory changed = fixture;
        changed[FIRST_PROOF_BYTE] ^= 0x01;
        vm.recordLogs();
        vm.prank(other);
        assertFalse(hook.verifyAndRecord(agentId, REQUEST, changed));
        assertTrue(hook.verifyAndRecord(agentId, REQUEST, fixture));
        (bool otherExists, bool otherValid,,) = registry.validations(agentId, other, REQUEST);
        (bool ownExists, bool ownValid,,) = registry.validations(agentId, address(this), REQUEST);
        assertTrue(otherExists && ownExists && ownValid);
        assertFalse(otherValid);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 4);
        _assertEvidence(logs[1], other, keccak256(changed));
        _assertEvidence(logs[3], address(this), keccak256(fixture));
    }

    function _assertEvidence(Vm.Log memory evidence, address validator, bytes32 calldataHash) private view {
        assertEq(evidence.emitter, address(registry));
        assertEq(evidence.topics.length, 4);
        assertEq(evidence.topics[0], keccak256("ValidationEvidence(uint256,bytes32,address,bytes32)"));
        assertEq(evidence.topics[1], bytes32(agentId));
        assertEq(evidence.topics[2], REQUEST);
        assertEq(evidence.topics[3], bytes32(uint256(uint160(validator))));
        assertEq(evidence.data, abi.encode(calldataHash));
    }

    function testRejectsUnknownAgentAndEmptyRequest() public {
        vm.expectRevert(abi.encodeWithSelector(IERC721Errors.ERC721NonexistentToken.selector, agentId + 1));
        hook.verifyAndRecord(agentId + 1, REQUEST, fixture);
        vm.expectRevert(ValidationRegistry.InvalidRequestHash.selector);
        hook.verifyAndRecord(agentId, bytes32(0), fixture);
    }
}
