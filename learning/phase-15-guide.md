# Phase 15 · 如何证明评价人确实付过款？

## 1. 核心概念翻译（CS 类比版）

- **授权摘要（paymentRef）**。把一份带签名的授权想成一条结构化订单。签名覆盖付款方、收款方、金额、时间窗口和 nonce，签名域还包含链 ID 和代币地址。本地合约用这份授权的 EIP-712 摘要查找付款记录。
- **结算交易（settlementTx）**。中继者把授权放进交易，交易哈希用来定位回执。知道哈希的人很多，评价资格只属于真正付款的地址。
- **结算时快照（snapshot）**。给服务商付款时记下当时的 Agent ID。即使这个钱包以后属于另一个 Agent，老订单仍然指向原来的服务商。
- **原子消费（atomic consumption）**。把评分当成数据库事务。登记凭证已用、更新评分总数与总分一起提交。第二次使用同一份凭证会失败。

## 2. 关键代码精读地图

沿一份授权读两个文件中的 66 行。

1. [MockUSDC.sol 第 59–94 行](../contracts/src/MockUSDC.sol#L59-L94)。先检查时间和 nonce，再验证签名。代币转账成功后，查询收款钱包对应的 Agent，排除零金额、自转账和所有者付款，最后写入 `payments` 并发出 `PaymentRecorded`。若余额不足，整笔交易回滚，nonce 和凭证都不会留下。
2. [ReputationRegistry.sol 第 31–60 行](../contracts/src/erc8004/ReputationRegistry.sol#L31-L60)。部署时固定可信的代币和身份合约。提交反馈时拒绝当前所有者和收款钱包，再从代币合约读出原始记录。检查付款方、Agent ID、金额与消费标记。成功后写入 `feedbackUsed`，累计评分并发出 `FeedbackSubmitted`。这两种事件共享同一个 `paymentRef`。

## 3. 10 分钟动手实验（Break-It Labs）

**实验 A · 追踪一笔坏证明的评价。** 在仓库根目录读取已保存的本地 Anvil 实测记录。

```sh
python3 - <<'PY'
import json
with open("benchmarks/results-phase15/paid_reviews.jsonl") as f:
    rows = list(map(json.loads, f))
paid = [row for row in rows if "review" in row]
assert len(paid) == len({row["paymentRef"] for row in paid}) == 4
for row in paid:
    assert row["paymentRef"] != row["settlementTx"]
    print(row["scenario"], row["review"]["score"], row["reputation"])
PY
```

四次评分依次为 100、100、0、0。坏证明出现时已经结算，付款方仍可给零分。第三笔后的整数均分是 66，第四笔后是 50。重新执行 `pnpm run demo:local` 可以看到新的授权摘要和交易哈希。

**实验 B · 尝试冒用和重复评价。** 使用[开发指南](../docs/DEVELOPER_GUIDE.md#verify-phase-3)中的 Foundry 和 Solidity 配置。

```sh
export PATH="$PWD/.tools/foundry:$PATH"
if [ -x "$PWD/.tools/solc/solc" ]; then export FOUNDRY_SOLC="$PWD/.tools/solc/solc"; fi
(cd contracts && forge test --match-contract ReputationRegistryTest \
  --match-test 'test(UnpaidOrWrongPayerCannotRate|SameReviewerCannotReusePaymentReference)' -vvvv)
```

预期两个测试都通过。查看调用轨迹，第一次错误是 `InvalidPaymentRef`，另一种错误是 `DuplicateFeedback`。前者没有消费他人的凭证，后者没有重复累加总分。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么还要从代币合约读取记录？** 授权签名只能表示同意付款。授权可能过期或因余额不足失败。只有成功转账后写入的记录才能证明付款。
2. **这能防止刷分吗？** 只能提高成本。每次评价都得有符合条件的独立转账，但同一人可能控制多个钱包，任何符合条件的正数金额都可能获得评价资格。合约也不能证明服务质量。
3. **可以直接复用到托管和公开链吗？** 本地托管走 `transferFrom`，锁款后可能退款。当前公开链部署也没有对应的付款记录接口。两条路径都没有接入这套自动评价。

延伸阅读：[EIP-3009](https://eips.ethereum.org/EIPS/eip-3009) · [EIP-712](https://eips.ethereum.org/EIPS/eip-712)
