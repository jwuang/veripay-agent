# Phase 9 · 证明不对，谁拿到钱？

## 1. 核心概念翻译（CS 类比版）

- **托管（escrow）**：像一笔带条件的预留。余额已经离开买方，但尚未转到服务商。原来的 x402 预付路径则在生成证明前已经把钱付给服务商。
- **输入承诺（input commitment）**：买方先把 12 个量化特征按固定顺序各编码成 32 字节，拼接后做 Keccak-256。合约用证明公开实例的前 12 项重算。另一份输入得到的有效证明也不能领取本订单的钱。
- **状态机（state machine）**：订单从未创建进入 Funded，随后只能到达一个终态。Released 付给服务商，InvalidProof、InputMismatch 和 Expired 都退给原买方。一次交易回滚不会更新状态。
- **链上可观察性**：合约能检查证明、区块时间、调用者和余额；无法观察买方是否读到 HTTP 响应。因此成功事件直接公布两个被证明的输出域元素，不依赖服务商在 JSON 里另报的标签。

## 2. 关键代码精读地图

1. [RiskEscrow.sol 第 51–68 行](../contracts/src/RiskEscrow.sol#L51-L68)：用链 ID、合约地址、买方地址和业务请求 ID 派生订单键。第二次使用相同键不能重复扣款。开单时核对注册钱包并固定收款方，随后从买方转入精确金额。授权额度不足时整笔预占回滚。
2. [同文件第 70–90 行](../contracts/src/RiskEscrow.sol#L70-L90)：先检查调用人、状态、期限和输入，再交给 Hook。合约按固定电路接收 3,072 字节证明与 14 个实例。当前 EZKL 23.0.5 编码比标准 ABI 尾部多 32 个零字节，重建时保留它们，确保登记摘要匹配原始 3,684 字节数据。
3. [同文件第 92–104 行](../contracts/src/RiskEscrow.sol#L92-L104)：到期后任何地址都能发起退款，但不能指定收款人。先写终态再转账，外加重入保护。无人调用时合约不会自行执行。
4. [共享托管实验的结算检查](../packages/client-agent/src/escrowTrial.ts#L116)：核对订单结果、输出、以托管合约为验证者的注册表记录、原始证明包摘要和三方余额。错误输入与超时应没有证明记录，不能把“没有调用验证器”误读为“验证器判定为假”。

## 3. 10 分钟动手实验（Break-It Labs）

先按[开发指南](../docs/DEVELOPER_GUIDE.md#run-the-payment-inspector)安装本地依赖。若模型制品尚未生成，先运行一次 `pnpm run demo:local`。无需测试网私钥或测试币。

**实验 A：让证明答非所问。**

```sh
pnpm run demo:escrow
```

查找 `unrelated`。服务商把第一个特征从 0.5 改为 0.25，所得证明对修改后的输入有效，但与买方承诺不符。结果应为 `refunded`，验证段 Gas 为 0，三方最终余额变化均为 0。对照 `mutated`：这次输入相同，证明改了一个字节，合约实际调用验证器后退款。末行应为：

```text
Escrow E2E: 1 release, 3 refunds, zero remaining escrow balance
```

**实验 B：把时钟推到截止时刻。**

```sh
(cd contracts && ../.tools/foundry/forge test --offline --use ../.tools/solc/solc \
  --match-test testTimeoutRefundAtExactBoundaryPaysOnlyBuyer -vv)
```

应显示 `1 passed`。测试在截止前一秒尝试退款，应失败；在截止时提交原本有效的证明也应失败。第三方此时能触发退款，但买方收回全部本金，第三方余额不变。模拟时钟只在本地测试链使用。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么只有指定服务商能提交？** 无效提交会立即退款。如果任何人都能提交，其他人可在正常交付之前终止订单。到期后结果已固定，允许第三方触发退款不改变受益人。
2. **这能证明模型刚刚执行过吗？** 不能。相同电路、相同量化输入的旧证明仍可能有效。订单键防止重复结算；若业务要求证明新鲜度，需把订单挑战纳入电路约束。
3. **退款是否代表买方毫无损失？** 仅退回托管的测试代币。授权、锁款和触发退款仍消耗 Gas。本地实验不证明在所有网络和价格下托管都更划算，也不能判定提示词注入。

延伸资料：[实测逐笔记录](../benchmarks/results-escrow/anvil.jsonl) · [ERC-20 授权和转账](https://eips.ethereum.org/EIPS/eip-20)
