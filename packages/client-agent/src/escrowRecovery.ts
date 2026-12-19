import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { keccak256, parseAbi, parseEventLogs, stringToHex, type Address, type Hash } from "viem";
import { RequestIdSchema } from "@veripay/shared";
import { tokenAbi, validationAbi } from "@veripay/shared/chain";
import { chainReader, chainWallet, repoRoot, type Runtime } from "@veripay/shared/runtime";

export const escrowAbi = parseAbi([
  "function fund(bytes32 requestId,uint256 agentId,address provider,uint256 amount,uint256 deadline,bytes32 inputsHash) returns (bytes32)",
  "function submit(bytes32 orderId,bytes proof,uint256[] instances)",
  "function refundExpired(bytes32 orderId)",
  "function orderIdFor(address buyer,bytes32 requestId) view returns (bytes32)",
  "function orders(bytes32 orderId) view returns (address,address,uint256,uint256,uint256,bytes32,uint8)",
  "function hook() view returns (address)",
  "function token() view returns (address)",
  "event Funded(bytes32 indexed orderId,address indexed buyer,address indexed provider,uint256 agentId,uint256 amount,uint256 deadline,bytes32 inputsHash)",
  "event Resolved(bytes32 indexed orderId,uint8 status,address indexed recipient,uint256 amount)",
  "event Prediction(bytes32 indexed orderId,uint256 lowLogit,uint256 highLogit)",
]);
const approvalAbi = parseAbi(["event Approval(address indexed owner,address indexed spender,uint256 value)"]);
export const escrowCases = { valid: 2, mutated: 3, unrelated: 4, timeout: 5 } as const;
export type EscrowCase = keyof typeof escrowCases;
export const price = 10_000n;

type Intent = {
  id: string; scenario: EscrowCase; time: string; inputsHash: Hash;
  approvalTx: Hash | null; deadline: string | null;
};
export type EscrowRecord = {
  id: string; scenario: EscrowCase; time: string; agentId: string; orderId: Hash; amount: string;
  status: "unconfirmed" | "funded" | "released" | "refunded";
  deadline?: string; approvalTx?: Hash; approvalGas?: number; fundingTx?: Hash; fundingGas?: number;
  resolutionTx?: Hash; resolutionGas?: number; verifierGas?: number; buyerDelta?: string; providerDelta?: string;
};

// Persist the UUID before signing. A crash between broadcast and receipt must leave
// enough information to find the order without replaying approve, fund or submit.
export async function openEscrow(runtime: Runtime, selected?: Address) {
  const { manifest, asset } = runtime;
  assert(runtime.mode === "local" && runtime.chain.id === 31337 && manifest.riskEscrow, "Local RiskEscrow required");
  const escrow = manifest.riskEscrow;
  const reader = await chainReader(runtime);
  assert((await reader.request({ method: "web3_clientVersion" })).toLowerCase().startsWith("anvil/"));
  const buyerWallet = await chainWallet(runtime, "client", selected);
  const buyer = buyerWallet.account.address.toLowerCase() as Address;
  const provider = manifest.providerWallet;
  const agentId = BigInt(manifest.providerAgentId);
  const contract = { address: escrow, abi: escrowAbi } as const;
  assert.notEqual(buyer, provider);
  assert.equal((await reader.readContract({ ...contract, functionName: "token" })).toLowerCase(), asset);
  assert.equal((await reader.readContract({ ...contract, functionName: "hook" })).toLowerCase(), manifest.zkValidationHook);
  const genesis = (await reader.getBlock({ blockNumber: 0n })).hash;
  const directory = process.env.VERIPAY_LEDGER_DIR || join(repoRoot, ".veripay", "ledger");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, `escrow-31337-${genesis}-${escrow}-${buyer}.sqlite`);
  function journal<T>(use: (db: DatabaseSync) => T) {
    const db = new DatabaseSync(path);
    try {
      db.exec("PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL");
      return use(db);
    } finally { db.close(); }
  }
  journal(db => db.exec(`CREATE TABLE IF NOT EXISTS intents (
    id TEXT PRIMARY KEY, scenario TEXT NOT NULL, time TEXT NOT NULL, inputsHash TEXT NOT NULL,
    approvalTx TEXT, deadline TEXT
  ) STRICT`));
  const orderFor = (id: string) => reader.readContract({ ...contract, functionName: "orderIdFor",
    args: [buyer, keccak256(stringToHex(id))] });
  const lookup = (id: string) => journal(db => db.prepare("SELECT * FROM intents WHERE id=?")
    .get(RequestIdSchema.parse(id)) as Intent | undefined);

  async function inspect(id: string): Promise<EscrowRecord> {
    const intent = lookup(id);
    assert(intent && Object.hasOwn(escrowCases, intent.scenario), "Unknown escrow request");
    const orderId = await orderFor(intent.id);
    const blockNumber = (await reader.getBlock()).number;
    const [payer, payee, agent, amount, deadline, digest, status] = await reader.readContract({
      ...contract, functionName: "orders", args: [orderId], blockNumber });
    const record: EscrowRecord = { id: intent.id, time: intent.time, scenario: intent.scenario,
      agentId: String(agentId), amount: String(price), orderId, status: "unconfirmed" };
    if (intent.approvalTx) {
      const approval = await reader.getTransactionReceipt({ hash: intent.approvalTx });
      assert.equal(approval.status, "success");
      const approvals = parseEventLogs({ abi: approvalAbi, eventName: "Approval",
        logs: approval.logs.filter(log => log.address.toLowerCase() === asset) });
      assert.equal(approvals.length, 1);
      const { owner, spender, value } = approvals[0].args;
      assert.deepEqual([owner.toLowerCase(), spender.toLowerCase(), value], [buyer, escrow, price]);
      record.approvalTx = intent.approvalTx;
      record.approvalGas = Number(approval.gasUsed);
    }
    if (status === 0) return record;
    assert(intent.approvalTx && intent.deadline);
    assert.deepEqual([payer.toLowerCase(), payee.toLowerCase(), agent, amount, String(deadline), digest],
      [buyer, provider, agentId, price, intent.deadline, intent.inputsHash], "Escrow terms differ from intent");
    const range = { ...contract, args: { orderId }, strict: true, fromBlock: 0n, toBlock: blockNumber } as const;
    async function transfer(hash: Hash, from: Address, to: Address) {
      const receipt = await reader.getTransactionReceipt({ hash });
      assert.equal(receipt.status, "success");
      const matches = parseEventLogs({ abi: tokenAbi, eventName: "Transfer",
        logs: receipt.logs.filter(log => log.address.toLowerCase() === asset) })
        .filter(({ args }) => args.from.toLowerCase() === from && args.to.toLowerCase() === to && args.value === price);
      assert.equal(matches.length, 1, "Missing matching escrow transfer");
      return Number(receipt.gasUsed);
    }
    const deposits = await reader.getContractEvents({ ...range, eventName: "Funded" });
    assert.equal(deposits.length, 1);
    record.fundingTx = deposits[0].transactionHash;
    record.fundingGas = await transfer(record.fundingTx, buyer, escrow);
    record.deadline = String(deadline);
    record.status = "funded";
    record.buyerDelta = String(-price);
    record.providerDelta = "0";
    if (status === 1) return record;

    const events = await reader.getContractEvents({ ...range, eventName: "Resolved" });
    assert.equal(events.length, 1);
    const { args, transactionHash } = events[0];
    const recipient = status === 2 ? provider : buyer;
    assert(status >= 2 && status <= 5 && args.status === status && args.amount === price);
    assert.equal(args.recipient.toLowerCase(), recipient);
    record.resolutionTx = transactionHash;
    record.resolutionGas = await transfer(transactionHash, escrow, recipient);
    record.status = status === 2 ? "released" : "refunded";
    record.buyerDelta = status === 2 ? String(-price) : "0";
    record.providerDelta = status === 2 ? String(price) : "0";
    const [exists, , gas] = await reader.readContract({ address: manifest.validationRegistry,
      abi: validationAbi, functionName: "validations", args: [agentId, escrow, orderId], blockNumber });
    if (exists) record.verifierGas = Number(gas);
    return record;
  }

  return {
    reader, buyerWallet, buyer, escrow, inspect,
    has: (id: string) => !!lookup(id),
    async begin(id: string, scenario: EscrowCase, inputsHash: Hash) {
      const orderId = await orderFor(id);
      const order = await reader.readContract({ ...contract, functionName: "orders", args: [orderId] });
      assert.equal(order[6], 0, "Order already exists on chain");
      journal(db => db.prepare("INSERT INTO intents(id,scenario,time,inputsHash) VALUES(?,?,?,?)")
        .run(id, scenario, new Date().toISOString(), inputsHash));
      return orderId;
    },
    bind(id: string, approval: Hash, deadline: bigint) {
      const result = journal(db => db.prepare("UPDATE intents SET approvalTx=?, deadline=? WHERE id=? AND approvalTx IS NULL")
        .run(approval, String(deadline), id));
      assert.equal(result.changes, 1);
    },
    async list() {
      const ids = journal(db => db.prepare("SELECT id FROM intents ORDER BY rowid DESC").all());
      const rows = [];
      for (const row of ids) rows.push(await inspect(String(row.id)));
      return rows;
    },
    async refund(id: string) {
      const order = await inspect(id);
      if (order.status !== "funded") return order;
      // On an idle automining chain the latest mined block can be arbitrarily old.
      if ((await reader.getBlock({ blockTag: "pending" })).timestamp < BigInt(order.deadline!)) return order;
      const hash = await buyerWallet.writeContract({ ...contract, functionName: "refundExpired", args: [order.orderId] });
      const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 60_000 });
      assert.equal(receipt.status, "success");
      const confirmed = await inspect(id);
      assert(confirmed.status === "refunded" && confirmed.resolutionTx === hash);
      return confirmed;
    },
  };
}
