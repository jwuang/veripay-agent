# Phase 12 · 买方进程退出后，怎样找回锁住的 0.01 MockUSDC？

## 1. 核心概念翻译（CS 类比版）

- **持久化意图（durable intent）**。把 UUID 想成数据库的主键。客户端可能在发出交易后、收到响应前退出，所以要在发交易前存下足够的检索信息。SQLite 与 EVM 分别提交，不能假设它们共享一个事务。
- **对账（reconciliation）**。类似文件系统重启后核对日志与磁盘。SQLite 记住用户打算购买什么，合约的 `orders` 记录订单进度，代币的 `Transfer` 事件说明谁付给谁多少钱。
- **幂等（idempotency）**。网络超时后，复用 UUID 可以找到原订单。换成新 UUID 就像重新点击一次下单，可能再付一次钱。
- **截止时间（deadline）**。合约根据执行交易的区块时间判断能否退款。空闲的 Anvil 可能很久没有新区块，客户端用 pending 区块预检。最终裁决来自交易执行时的合约。

## 2. 关键代码精读地图

从买方调用顺序读以下 73 行。记下每一段结束时已经落盘或上链的数据。

1. [escrowTrial.ts 第 67–80 行](../packages/client-agent/src/escrowTrial.ts#L67-L80)。策略通过后先保存请求 ID 和量化输入摘要，再授权精确金额。收到批准回执后调用 `bind` 持久化批准交易和截止时间，随后才发 `fund`。即使这时进程消失，原 UUID 仍能定位订单。余额断言在原有托管余额上加 10,000，因此可与尚未退款的另一笔订单共存。
2. [escrowRecovery.ts 第 74–116 行](../packages/client-agent/src/escrowRecovery.ts#L74-L116)。从 UUID 取出意图，用买方地址和请求摘要调用 `orderIdFor`。固定区块号读取合约状态。先核对授权，再核对付款方、收款方、代理、金额、期限和输入摘要。通过正确合约发出的 `Funded` 找到交易，再检查 MockUSDC 的转账方向和金额。只有批准记录的订单仍然显示 `unconfirmed`。
3. [escrowRecovery.ts 第 117–132 行](../packages/client-agent/src/escrowRecovery.ts#L117-L132)。读取唯一的 `Resolved` 事件，核对收款方与状态。成功释放时收款人是服务商，退款时收款人是买家。用交易哈希读回转账证据，就能在丢失原响应后重建结果。

## 3. 10 分钟动手实验（Break-It Labs）

准备一个独立的本地 Anvil。按 [开发指南](../docs/DEVELOPER_GUIDE.md#recover-a-locked-order) 设置 `VERIPAY_ESCROW=true` 后部署、给买方铸造测试币并启动证明服务。以下两个实验共用这条链和同一个终端。若已启动一次性演示，请另开独立环境。

**实验 A：锁款后断开推理服务。** 临时将这一次购买的推理地址设为本地 Anvil RPC。该端口不会返回推理结果。命令退出 1 符合预期。

```sh
id=$(node -p 'crypto.randomUUID()')
ZKML_SERVICE_URL=http://127.0.0.1:8545 pnpm --filter @veripay/client-agent escrow buy "$id"
pnpm --filter @veripay/client-agent escrow show "$id"
pnpm --filter @veripay/client-agent escrow refund "$id"
```

预期 `show` 命令能显示 `"status": "funded"`、`fundingTx`、`deadline` 和 `"buyerDelta": "-10000"`。若还没到期，退款命令返回非零退出码，余额不变。再运行 `show`，观察同一个 `orderId`。

**实验 B：验证重复退款不会再发交易。** 等到上述 300 秒期限过后再执行。保持原 Anvil 运行。不要同时运行其他会写链的程序。

```sh
pnpm --filter @veripay/client-agent escrow refund "$id"
cast block-number --rpc-url http://127.0.0.1:8545
pnpm --filter @veripay/client-agent escrow refund "$id"
cast block-number --rpc-url http://127.0.0.1:8545
```

预期两次显示相同的 `resolutionTx`、`"status": "refunded"` 和 `"buyerDelta": "0"`。两次区块号相同。净变化只计算 MockUSDC 本金，退款交易仍消耗 Gas。结束实验后再关闭这条独立的 Anvil。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么不能看到 HTTP 失败就重新购买？** 推理开始之前合约可能已经锁款。先用原 ID 核对锁款与结算事件，才能判断本金的位置。
2. **如何验证重启恢复没有悄悄补发代币？** 同时比较重启前后的区块高度、买方和合约余额、注册表及原始交易哈希。测试还在买方被强制终止后启动独立进程读回同一订单。
3. **若两个调用者同时申请退款会怎样？** 两个客户端可能都读到已锁款。合约执行时再次检查订单状态，第一笔成功后，后续交易无法再次转出本金。并发竞争仍可能产生失败交易和 Gas 开销。

延伸阅读：[SQLite 事务](https://www.sqlite.org/lang_transaction.html) · [Solidity 事件与日志](https://docs.soliditylang.org/en/latest/contracts.html#events)
