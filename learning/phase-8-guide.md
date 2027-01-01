# Phase 8 · 断线后怎样查清一笔付款

## 1. 核心概念翻译（CS 类比版）

- **幂等键（idempotency key）**：像订单号。重试必须沿用同一 UUID。若改用新 ID，系统会把它当作第二笔订单，即使输入完全相同。
- **授权 nonce**：像一次性票据编号。数据库中的请求 ID 对应本地订单，nonce 用来定位链上的那次授权。收款人、金额相同也不能证明是同一笔扣款。
- **事务（transaction）**：两个客户端都可能读到最后一份预算。SQLite 的 `BEGIN IMMEDIATE` 先取得写入资格，再检查余额和预占，避免两个进程同时获批。不在等待 HTTP 或 RPC 时占用写锁。
- **前缀和（prefix sum）**：给每条预占保存累计金额。当前累计值减去窗口起点及之前的累计值，就是窗口内用量。用序号区分同一毫秒的记录；金额以十进制文本保存，在 TypeScript 中做 BigInt 运算。

## 2. 关键代码精读地图

1. [sqliteLedger.ts 第 43–52 行](../packages/guardrail/src/sqliteLedger.ts#L43-L52)：写事务在所有检查和写入完成后才提交，异常则关闭连接，未提交的写入回滚。数据库故障不会切换到另一份空账本。
2. [第 65–88 行](../packages/guardrail/src/sqliteLedger.ts#L65-L88)：检查 ID、nonce 和时钟。借助时间索引查三个累计值，分别核对小时和每日上限。预占按授权时刻计入，即使服务超时也不会提前释放额度。窗口过期不删除订单号。
3. [agent.ts 第 68–83 行](../packages/client-agent/src/agent.ts#L68-L83)：核实成功回执里指定代币的 `Transfer` 和 `AuthorizationUsed`。交易必须匹配付款方、收款方、金额和 nonce，交易区块也不能早于签名前记录的高度。
4. [第 88–109 行](../packages/client-agent/src/agent.ts#L88-L109)：已确认记录直接返回。否则根据付款方和 nonce 查签名前记录的高度起最多 2,000 个区块，也能用 `--tx` 提供候选哈希。没有匹配时保持未确认，不能当作未扣款。

状态为 `RESERVED` → `UNCONFIRMED` → `SETTLED_INCOMPLETE` → `ACCEPTED` 或 `REJECTED`。恢复只找回付款凭证，不伪造推理响应，也不重新评分、自动退款或再次签名。

## 3. 10 分钟动手实验（Break-It Labs）

**实验 A：同时抢最后一份额度。** 从仓库根目录运行：

```sh
pnpm --filter @veripay/guardrail exec vitest run test/sqliteLedger.test.ts
```

查找 `serializes reservations` 对应的测试。两个子进程用不同请求 ID 同时申请一份额度，断言恰有一个成功，另一方返回 `HOURLY_BUDGET_EXCEEDED`。同一测试文件还把窗口计算与 320 步逐笔重算对照。

**实验 B：断开推理，丢弃结算响应头。** 使用已安装的本地依赖和 Chromium：

```sh
pnpm --filter @veripay/dashboard build
pnpm run dashboard:e2e
```

观察 `a body hash alone leaves settlement unconfirmed` 与 `lost receipts reconcile by nonce`。前一项断言不相信正文里的哈希；后一项尝试另一笔同金额的交易，必须被拒绝。浏览器点 `Check payment` 后，原交易变为 `Paid · incomplete`；新 CLI 进程重查和重试均不改变余额、区块高度或评分。

手动操作可参考 [CLI 对账步骤](../docs/DEVELOPER_GUIDE.md#payment-recovery)。长期运行时请备份 `.veripay/ledger`，不要删除它来处理失败请求。演示启动器为每条一次性链创建独立临时目录，退出后不保留。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **nonce 能替代业务请求 ID 吗？** 不能。签名 SDK 可以为同一业务生成新的授权，必须在签名前对订单号查重。
2. **进程在签名后崩溃，为什么不能直接再试一次？** 授权可能已经送达并完成结算。先按持久化 nonce 查回执，不能把暂时查不到的结果等同于未付款。
3. **能保证跨主机恰好支付一次吗？** 不能。这里的保护范围是共用本地数据库、同一链、代币和付款钱包。跨主机需要共享一致性存储；保证已付费结果交付还需要额外的协议支持。

延伸阅读：[SQLite 事务](https://www.sqlite.org/lang_transaction.html) · [EIP-3009](https://eips.ethereum.org/EIPS/eip-3009)
