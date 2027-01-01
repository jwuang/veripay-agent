# Phase 4 · 跟一笔 0.01 MockUSDC 的 HTTP 请求

## 核心概念翻译（CS 类比版）

- **HTTP 402 和 x402 v2**。把它看成应用层的一次握手。客户端第一次 POST 只发推理输入，网关用 `PAYMENT-REQUIRED` 返回资产、收款地址、金额和时限。客户端检查报价，通过后才用 `PAYMENT-SIGNATURE` 重发同一份输入。返回的 `PAYMENT-RESPONSE` 给出结算交易哈希，客户端可以凭它向自己的链节点取证。
- **EIP-3009 授权和 facilitator**。签名像一张只允许执行一次的转账工单。它绑定链、代币、付款方、收款方、金额、期限和随机 nonce。facilitator 的 `/verify` 检查工单，`/settle` 用中继钱包付 Gas 把工单提交给 MockUSDC 合约。代币有六位小数，整数 10,000 就是 0.01 MockUSDC。
- **upfront 结算**。一条请求跨 HTTP 服务、EVM 和证明服务。网关先拿到结算回执，再向 FastAPI 请求推理。每个 HTTP 请求有自己的异步上下文，200 响应携带这次结算的哈希。后续任何一步失败，已经挖出的转账都会保留。
- **计算正确性与响应安全**。可以把验证分成两个断言。一个断言检查固定模型、原始输入和公开输出是否对应，另一个检查返回的文字能否交给调用方。实测中，一条带角色标记的备注随有效证明一起返回。验证合约记下 `true`，防火墙隔离了整份响应，付款钱包给出 0 分反馈。

## 关键代码精读地图

从报价读到链上记录。读到异常分支时，分别判断钱包是否已付款、服务是否已交付、结果能否使用。

| 位置 | 数据流与设计原因 |
| --- | --- |
| [guardedFetch.ts 第 91–115 行](../packages/guardrail/src/guardedFetch.ts#L91-L115) | `evaluate` 用本机的 request ID 查重并预占整数预算。SDK 生成 nonce 后，签名回调核对 EIP-712 域、双方地址、金额和有效期，把 nonce 绑到已有预占，再调用钱包。 |
| [guardedFetch.ts 第 128–143 行](../packages/guardrail/src/guardedFetch.ts#L128-L143) | 第二次 POST 携带签名。网关若已收款，推理服务随后中断，HTTP 502 也可能带有结算头。客户端先核实付款，出错时停止交付。正文里的哈希不能单独证明付款。 |
| [agent.ts 第 68–83 行](../packages/client-agent/src/agent.ts#L68-L83) | 客户端只看指定代币合约发出的事件。交易必须成功，且同一回执里恰有一条金额和双方匹配的 `Transfer`，以及一条付款者与本次 nonce 匹配的 `AuthorizationUsed`，才保存扣款凭据。 |
| [agent.ts 第 130–143 行](../packages/client-agent/src/agent.ts#L130-L143) | HTTP 200 之后，客户端把本地请求的 12 项特征、响应的预测和证明交给可信的 `/verify`。服务中断时，已经确认的扣款依然有效，推理结果不会交付。 |
| [agent.ts 第 151–163 行](../packages/client-agent/src/agent.ts#L151-L163) | 调用 `verifyAndRecord` 后，按回执区块读回验证记录。Hook 的验证段 Gas 来自记录，整笔交易 Gas 来自回执。原生与链上验证均通过才认可证明。 |

付款确认后的异常由 [agent.ts 第 196–199 行](../packages/client-agent/src/agent.ts#L196-L199) 单独处理。看到 `SETTLED_INCOMPLETE` 先核对交易，不要直接重新下单。一次服务中断本身不会导致差评或拉黑。

## 10 分钟动手实验（Break-It Labs）

使用开发指南的持久本地栈、已生成的 Phase 2 产物和一条新部署的 Anvil 链。按开发指南给默认买方铸造 100,000 个最小单位。启动网关的终端使用 `LOCAL_FAULTS=1 pnpm --filter @veripay/server-gateway start`。下面两项实验在仓库根目录的同一个终端依次操作。也可以运行 `pnpm run demo:local` 查看自动化对照的逐案 JSON。[本地启动与铸币命令](../docs/DEVELOPER_GUIDE.md#verify-phase-4)

**实验一 · 把报价从 0.10 调回 0.01。** 先建独立的实验目录，避免沿用旧链里该钱包留下的拒绝记录。两个辅助函数只负责启动客户端并缩短终端输出。

```sh
lab_dir=$(mktemp -d)
export DENYLIST_DIR="$lab_dir/denylist" VERIPAY_LEDGER_DIR="$lab_dir/ledger"
pay() {
  node --import tsx packages/client-agent/src/main.ts "$@"
}
show_result() {
  python3 - "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as f:
    run = json.load(f)
result, trace = run["result"], run["evidence"]
print(result["status"], result.get("reason", ""), trace["http"], "signatures", trace["signatures"])
if "nativeValid" in trace:
    print("native/on-chain", trace["nativeValid"], trace["onchainValid"])
PY
}
pay --scenario=overcharge > "$lab_dir/quote.json"
show_result "$lab_dir/quote.json"
pay > "$lab_dir/happy.json"
show_result "$lab_dir/happy.json"
```

第一条 CLI 退出 2，打印 `blocked SINGLE_REQUEST_BUDGET_EXCEEDED [402] signatures 0`。第二条退出 0，显示 `accepted`、`[402, 200]`、`signatures 1` 和 `native/on-chain True True`。用开发指南中的 `rpc`、`token`、`buyer` 运行 `cast call --rpc-url "$rpc" "$token" 'balanceOf(address)(uint256)' "$buyer"`。实跑时，超额报价前后都是 100,000，正常请求后为 90,000。单笔上限是 50,000。第一次请求在钱包签名前就返回了。

**实验二 · 改一个证明字节，再重开客户端。** 保留上一步的链、钱包与 `DENYLIST_DIR`。网关的 `fake_proof` 开关让证明服务先生成真实证明，再翻转末字节并重新编码 calldata。

```sh
pay --scenario=fake_proof > "$lab_dir/changed.json"
show_result "$lab_dir/changed.json"
pay > "$lab_dir/reopened.json"
show_result "$lab_dir/reopened.json"
```

改包请求返回 `rejected INVALID_PROOF [402, 200] signatures 1` 和 `native/on-chain False False`。买方余额从 90,000 降到 80,000。最后一条命令启动全新的 Node 进程，发出普通请求，得到 `blocked RECIPIENT_BLOCKED [402] signatures 0`，余额保持 80,000。两条 CLI 均退出 2。按 `paymentRef` 可以在信誉事件中定位这次已结算付款的 0 分反馈。

## 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **同一个付款者连续购买两份价格相同的推理，如何区分收据？** 本机 request ID 绑定请求，EIP-3009 nonce 绑定一次转账授权。客户端核对代币事件中的付款地址和该次 nonce，再核对收款地址及金额。链上记录还绑定付款哈希和 calldata 摘要。进程重启后，链上已用 nonce 仍有效，使用同一 SQLite 目录的客户端也保留预算和 request ID 查重记录。
2. **为什么提示注入场景可以同时出现链上验证成功和零分？** 电路约束的是公开输入与固定模型的输出。备注文本在电路之外。客户端分别检查证明和文本，再决定是否交付。演示将两个判定分别记录为 `onchainValid=true` 与 `PROMPT_INJECTION`。
3. **零历史信誉的本地服务如何得到第一笔订单？恶意响应会损失多少？** 仅对部署清单明确允许、已注册、链上评价数与分数均为零的本地收款方开放冷启动。有评价后执行 60 分门槛。两次真实好评和两次零分产生 50 分平均值，未将收款方列入拒绝名单的第三个买方也在签名前停下。一次已通过预算的坏响应可花掉本次 0.01 MockUSDC，后续拒付能限制继续支出。

对照 HTTP 抓包时查三种 v2 头的方向与字段。[x402 官方 HTTP 402 文档](https://docs.x402.org/core-concepts/http-402)

对照代币事件时查 `transferWithAuthorization`、`AuthorizationUsed` 与非顺序 nonce 的定义。[ERC-3009 规范](https://eips.ethereum.org/EIPS/eip-3009)
