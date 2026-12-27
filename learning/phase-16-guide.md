# Phase 16 · 从一笔 0.01 测试 USDC 追到链上的推理证明

## 1. 核心概念翻译（CS 类比版）

- **授权与广播**。买方像在一条 RPC 请求上签字，授权收款方和金额。x402 中继服务提交这条授权并支付转账交易的 Gas。买方随后自己提交验真交易，因此仍需测试 ETH。
- **关联键**。付款交易哈希、请求 UUID 和证明包摘要共同参与计算 `requestHash`。可以把它理解为数据库里跨两笔交易的复合键。只看服务商名字，无法确认这份证明对应哪一次付款。
- **模拟与落块**。`eth_call` 可以先执行合约逻辑并读取结果，状态变化会被丢弃。公开交易成功后，才能在链上查到这次写入的验证记录。
- **幂等**。在签名前用独占创建写入本地意图文件。客户端如果突然退出，下次启动先查这笔意图。只有原始付款得到确认时才能说已付费，仍需另外核对交付结果。

## 2. 关键代码精读地图

沿 [sepoliaPurchase.ts](../packages/client-agent/src/sepoliaPurchase.ts) 的 73 行查看证据。

1. [第 73–95 行](../packages/client-agent/src/sepoliaPurchase.ts#L73-L95)。读取结算和验真回执，检查先后顺序、合约、验证者与最终确认高度。只解析目标 USDC 合约发出的授权和转账日志，要求 nonce、付款人、收款人和金额都能对应。
2. [第 96–128 行](../packages/client-agent/src/sepoliaPurchase.ts#L96-L128)。解码验证器调用，核对 12 个合成输入量化后的数值。用付款哈希和实际证明包重新计算请求摘要，在回执区块读取验证记录，再核对事件和双方余额。验证段的 Gas 已计入验真交易。
3. [第 202–218 行](../packages/client-agent/src/sepoliaPurchase.ts#L202-L218)。用 `wx` 独占写文件。重复请求若已有回执就只读复核，否则查原账本。恢复付款凭证不会补发推理或自动退款。

## 3. 10 分钟动手实验（Break-It Labs）

**实验 A · 不用钱包检查公开购买。** 在仓库根目录安装 JS 依赖后运行以下只读命令。

```sh
pnpm run pay:sepolia --verify
```

预期看到 `Base Sepolia payment and proof verified`、结算区块 `77248429`、验真区块 `77248444` 和 `valid=true`。命令使用公开 RPC，需要网络和历史区块状态。比较 [Phase 7 部署清单](../contracts/deployments/base-sepolia.json) 和 [Phase 16 购买清单](../contracts/deployments/base-sepolia-payment.json)，注意前一次只有证明验证，这一次还可以追踪买方付款。

**实验 B · 只在内存中改错金额。** 以下脚本不会签名、发交易或改动文件。

```sh
python3 - <<'PY'
import json
from pathlib import Path
r = json.loads(Path('contracts/deployments/base-sepolia-payment.json').read_text())
for price in [int(r['amount']), int(r['amount']) + 1]:
    print(price, list(map(int, r['balanceDelta'])) == [-price, price])
PY
```

预期输出 `10000 True` 和 `10001 False`。这个实验只检查本地数字是否一致。实验 A 还独立读取链上记录，避免把手写的余额变化误当成真实转账。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么付款交易的发送者可以与买方不同？** 中继服务负责提交授权。实际付款人要从代币合约的授权与转账事件中核对。
2. **验真成功能证明哪些事？** 特定验证器接受了这组公开输入和输出。请求摘要还把证明关联到本次付款。HTTP 402 和 200、原生验真及服务调用耗时仍属于客户端观察。
3. **测试网付款能否增加 Phase 15 的信誉分？** 当前不能。Phase 15 依赖本地 MockUSDC 写入的资格记录，公开 USDC 合约没有这套接口。测试网客户端跳过自动评分。

延伸阅读：[Base Sepolia 网络参数](https://docs.base.org/get-started/connect-to-base) · [Circle 的测试 USDC 地址](https://developers.circle.com/stablecoins/usdc-contract-addresses)
