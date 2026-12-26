// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script} from "forge-std/Script.sol";
import {Halo2Verifier} from "../src/Halo2Verifier.sol";
import {MockUSDC} from "../src/MockUSDC.sol";
import {RiskEscrow} from "../src/RiskEscrow.sol";
import {IdentityRegistry} from "../src/erc8004/IdentityRegistry.sol";
import {ReputationRegistry} from "../src/erc8004/ReputationRegistry.sol";
import {ValidationRegistry} from "../src/erc8004/ValidationRegistry.sol";

contract DeployLocal is Script {
    error LocalChainOnly(uint256 chainId);

    function run() external {
        if (block.chainid != 31337) revert LocalChainOnly(block.chainid);

        vm.startBroadcast();
        IdentityRegistry identity = new IdentityRegistry();
        MockUSDC token = new MockUSDC(identity);
        ReputationRegistry reputation = new ReputationRegistry(identity, token);
        Halo2Verifier verifier = new Halo2Verifier();
        ValidationRegistry validation = new ValidationRegistry(identity, address(verifier));
        uint256 providerAgentId = identity.register("urn:veripay:local:risk-provider");
        RiskEscrow escrow;
        if (vm.envOr("VERIPAY_ESCROW", false)) escrow = new RiskEscrow(token, validation);
        vm.stopBroadcast();

        string memory obj = "local";
        vm.serializeUint(obj, "chainId", block.chainid);
        vm.serializeAddress(obj, "mockUSDC", address(token));
        if (address(escrow) != address(0)) vm.serializeAddress(obj, "riskEscrow", address(escrow));
        vm.serializeAddress(obj, "identityRegistry", address(identity));
        vm.serializeAddress(obj, "reputationRegistry", address(reputation));
        vm.serializeAddress(obj, "halo2Verifier", address(verifier));
        vm.serializeAddress(obj, "validationRegistry", address(validation));
        vm.serializeAddress(obj, "zkValidationHook", address(validation.hook()));
        vm.serializeUint(obj, "providerAgentId", providerAgentId);
        string memory manifest = vm.serializeAddress(obj, "providerWallet", identity.agentWallet(providerAgentId));
        vm.createDir("deployments", true);
        vm.writeJson(manifest, "deployments/local.json");
    }
}
