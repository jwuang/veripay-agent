pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Halo2Verifier} from "./Halo2Verifier.sol";
import {ValidationRegistry} from "./erc8004/ValidationRegistry.sol";
import {ZkValidationHook} from "./ZkValidationHook.sol";

contract RiskEscrow is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status { None, Funded, Released, InvalidProof, InputMismatch, Expired }

    struct Order {
        address buyer;
        address provider;
        uint256 agentId;
        uint256 amount;
        uint256 deadline;
        bytes32 inputsHash;
        Status status;
    }

    IERC20 public immutable token;
    ValidationRegistry public immutable registry;
    ZkValidationHook public immutable hook;
    mapping(bytes32 => Order) public orders;

    error LocalOnly();
    error InvalidTerms();
    error WrongProvider();
    error OrderAlreadyUsed();
    error NotFunded();
    error DeadlineReached();
    error TooEarly();

    event Funded(bytes32 indexed orderId, address indexed buyer, address indexed provider,
        uint256 agentId, uint256 amount, uint256 deadline, bytes32 inputsHash);
    event Resolved(bytes32 indexed orderId, Status status, address indexed recipient, uint256 amount);
    event Prediction(bytes32 indexed orderId, uint256 lowLogit, uint256 highLogit);

    constructor(IERC20 token_, ValidationRegistry registry_) {
        if (block.chainid != 31337) revert LocalOnly();
        if (address(token_).code.length == 0 || address(registry_).code.length == 0) revert InvalidTerms();
        token = token_;
        registry = registry_;
        hook = registry_.hook();
    }

    function orderIdFor(address buyer, bytes32 requestId) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), buyer, requestId));
    }

    function fund(bytes32 requestId, uint256 agentId, address provider, uint256 amount, uint256 deadline,
        bytes32 inputsHash) external nonReentrant returns (bytes32 orderId)
    {
        if (requestId == bytes32(0) || inputsHash == bytes32(0) || amount == 0 || deadline <= block.timestamp) {
            revert InvalidTerms();
        }
        if (provider == address(0) || provider == msg.sender || provider == address(this)
            || registry.identity().agentWallet(agentId) != provider) revert WrongProvider();
        orderId = orderIdFor(msg.sender, requestId);
        if (orders[orderId].status != Status.None) revert OrderAlreadyUsed();
        orders[orderId] = Order(msg.sender, provider, agentId, amount, deadline, inputsHash, Status.Funded);
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Funded(orderId, msg.sender, provider, agentId, amount, deadline, inputsHash);
    }

    function submit(bytes32 orderId, bytes calldata proof, uint256[] calldata instances) external nonReentrant {
        Order storage order = orders[orderId];
        if (order.status != Status.Funded) revert NotFunded();
        if (msg.sender != order.provider) revert WrongProvider();
        if (block.timestamp >= order.deadline) revert DeadlineReached();
        if (instances.length != 14 || keccak256(abi.encodePacked(instances[:12])) != order.inputsHash) {
            _resolve(orderId, order, Status.InputMismatch);
            return;
        }
        if (proof.length != 3072) {
            _resolve(orderId, order, Status.InvalidProof);
            return;
        }
        bytes memory ezklPacket = bytes.concat(abi.encodeCall(Halo2Verifier.verifyProof, (proof, instances)), bytes32(0));
        if (!hook.verifyAndRecord(order.agentId, orderId, ezklPacket)) {
            _resolve(orderId, order, Status.InvalidProof);
            return;
        }
        emit Prediction(orderId, instances[12], instances[13]);
        _resolve(orderId, order, Status.Released);
    }

    function refundExpired(bytes32 orderId) external nonReentrant {
        Order storage order = orders[orderId];
        if (order.status != Status.Funded) revert NotFunded();
        if (block.timestamp < order.deadline) revert TooEarly();
        _resolve(orderId, order, Status.Expired);
    }

    function _resolve(bytes32 orderId, Order storage order, Status status) private {
        order.status = status;
        address recipient = status == Status.Released ? order.provider : order.buyer;
        token.safeTransfer(recipient, order.amount);
        emit Resolved(orderId, status, recipient, order.amount);
    }
}
