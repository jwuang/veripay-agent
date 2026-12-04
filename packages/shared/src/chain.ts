import { parseAbi } from "viem";

export const tokenAbi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function mint(address,uint256)",
  "function authorizationState(address,bytes32) view returns (bool)",
  "event Transfer(address indexed from,address indexed to,uint256 value)",
  "event AuthorizationUsed(address indexed authorizer,bytes32 indexed nonce)",
]);
export const identityAbi = parseAbi([
  "function register(string) returns (uint256)",
  "function agentWallet(uint256) view returns (address)",
  "event Registered(uint256 indexed agentId,string agentURI,address indexed owner)",
  "function getAgentByWallet(address) view returns (uint256 agentId,string uri,bool exists)",
]);
export const reputationAbi = parseAbi([
  "function getReputationSummary(uint256) view returns (uint256 count,uint256 averageScore)",
  "function submitFeedback(uint256,uint8,string,bytes32)",
  "event FeedbackSubmitted(uint256 indexed agentId,address indexed reviewer,uint8 score,string tag,bytes32 indexed paymentRef)",
]);
export const hookAbi = parseAbi(["function verifyAndRecord(uint256,bytes32,bytes) returns (bool)"]);
export const validationAbi = parseAbi([
  "function validations(uint256,address,bytes32) view returns (bool exists,bool valid,uint256 gasUsed,bytes32 calldataHash)",
  "event ValidationRecorded(uint256 indexed agentId,bytes32 indexed requestHash,bool valid,uint256 gasUsed)",
  "event ValidationEvidence(uint256 indexed agentId,bytes32 indexed requestHash,address indexed validator,bytes32 calldataHash)",
]);
