# Phase 1 · 一笔报价怎样获得本地放行

## 核心概念翻译（CS 类比版）

- **x402 报价（payment quote）** 像一次尚待批准的 RPC 调用。服务端提出金额、资产、网络和收款人。客户端用 Zod 解出策略认识的字段，再按自己的配置决定是否放行。附在响应里的文字没有修改配置的权限。
- **最小单位与滚动预算（atomic units / rolling budget）** 类似以“分”记账。本项目的 USDC 精度是六位，0.05 USDC 对应整数 `50000`。单笔、最近一小时和最近二十四小时的上限都用整数比较。一笔放行会立即预占预算，后续结算结果不影响这次预占。
- **请求标识与授权随机数（requestId / nonce）** 是两把不同的查重键。本地 UUID 标识一次业务请求，重试沿用它。调用方提供的 32 字节 nonce 标识一次支付授权。共用同一账本的两个调用，即使只重复其中一把键，也只能有一个获准。
- **失败即拒绝（fail-closed）** 类似操作系统的权限检查。启用 ERC-8004 身份或信誉要求后，查询失败、数据损坏、收款人未注册或分数低于门槛都会返回具体拒绝原因。单元测试从可注入的查询接口提供数据，实际运行策略和账本。
- **提示注入防火墙（prompt firewall）** 把接口返回的备注、错误消息或头字段当作外部输入。它检查单个字符串及一层连续 Base64 候选，命中规则就返回空的 `sanitizedText`。即使 `safe` 为真，上层也只能把该字段用作数据。允许钱包花钱的判定始终在 LLM 上下文之外。

## 关键代码精读地图

从签名前的策略入口跟到内存账本，再沿返回值回到调用方。两段共 69 行，分别是 [policyEngine.ts 第 37–70 行](../packages/guardrail/src/policyEngine.ts#L37) 和 [spendLedger.ts 第 14–48 行](../packages/guardrail/src/spendLedger.ts#L14)。

| 顺序 | 读哪一段 | 数据怎样变化 |
| --- | --- | --- |
| 1 | 策略第 37–44 行 | 分别解析服务端报价和本地请求标识。任一解析失败都会立即返回，服务端没有机会替调用方指定用于查重的 ID。 |
| 2 | 策略第 46–53 行 | 依次检查网络、资产、收款人拒绝名单和可选的允许名单。拒绝名单优先。金额转为 `bigint` 后与单笔上限比较，刚好等于上限仍可继续。 |
| 3 | 策略第 55–68 行 | 按配置等待身份与信誉查询，使用报价中的网络和收款地址作为查询键。通过阈值后才调用账本。异步查询期间其他请求可能已经花掉余量。 |
| 4 | 账本第 14–24 行 | 同步验证预占参数，并查询已用请求 ID 和 nonce。两次信誉查询即使同时完成，后返回的调用仍会看到先前调用写下的记录。 |
| 5 | 账本第 26–43 行 | 取毫秒时钟并检查其有效性。窗口为 `(now - 窗口长度, now]`，恰好到达左端点的旧支出过期。把本次金额计入候选总额，小时或天预算超限就拒绝。 |
| 6 | 账本第 45–48 行，回到策略第 67–70 行 | 通过后连续写入支出、请求 ID 和可选 nonce，中间没有 `await`。调用方取回经过校验并冻结的报价。后续签名器应绑定这份报价。 |

## 10 分钟动手实验（Break-It Labs）

在仓库根目录把下列函数粘贴到 Bash 或 Zsh。它给指定测试制作临时副本，只替换输入，保留全部断言。命令退出时会清理副本。

```sh
phase1_lab() (
  cd packages/guardrail || exit 1
  probe=$(mktemp --suffix=.test.ts test/phase1-lab.XXXXXX) || exit 1
  trap 'rm -f -- "$probe"' EXIT
  sed "$2" "$1" > "$probe" || exit 1
  pnpm exec vitest run "$probe"
)
```

**实验一 · 多付一个最小单位。** 单笔上限是 0.05 USDC。在原本期望放行的用例中，把输入从 `50000` 改成 `50001`。

```sh
phase1_lab test/policyEngine.test.ts 's/^      amount: "50000",$/      amount: "50001",/'
```

观察 `SINGLE_REQUEST_BUDGET_EXCEEDED` 和 `1 failed | 41 passed (42)`。红色断言说明这次报价在写账本之前就被拒绝。复跑原文件可看到等于上限的对照用例通过。

```sh
pnpm --filter @veripay/guardrail exec vitest run test/policyEngine.test.ts
```

**实验二 · 在看起来相同的备注中保留一个不可见字符。** 下面在正常备注中插入 U+200B，再由原测试把备注编码为 Base64。终端显示的两个反斜杠用于让 sed 把一个反斜杠写进 TypeScript 字符串。

```sh
phase1_lab test/promptFirewall.test.ts 's/Buffer\.from("Standard credit note\.")/Buffer.from("Standard credit\\u200b note.")/'
```

观察 `base64-injection`、`hidden-unicode`、空的 `sanitizedText` 和 `1 failed | 36 passed (37)`。原断言期望普通备注可以原样传递。插入不可见字符后，一层解码使检查器看见了它。复跑原文件可看到普通备注、短文本和二进制零字节样本都通过各自的放行断言。

```sh
pnpm --filter @veripay/guardrail exec vitest run test/promptFirewall.test.ts
```

## 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **JavaScript 在一个线程上运行，为什么还要测试并发花钱？** 两次调用都可能在信誉查询的 `await` 处让出执行权。把预算检查和写记录放进共享账本的一次同步调用，第二次预占才能观察到第一次产生的支出或重放记录。每个钱包在同一进程内应共用一个账本。
2. **一笔支出超过二十四小时后，重试一定能放行吗？** 过期释放的是滚动预算。成功预占过的请求 ID 和 nonce 会保留到该账本生命周期结束。时钟抛错时尚未预占，恢复后同一请求可以重试。进程重启会清空本地账本，链上授权有独立的 nonce 状态。[ERC-3009 授权与 nonce](https://eips.ethereum.org/EIPS/eip-3009#specification)
3. **为什么保留 UTF-8 BOM？通过防火墙的文字能授权转账吗？** 明文扫描会看到这个不可见字符。解码 Base64 时设置 `ignoreBOM: true` 会在输出中保留 BOM，使同一条 Unicode 规则能够检查它。文本分类决定可以转交哪些内容。独立的本地策略判定网络、收款人、额度和重放状态是否满足支付条件。[Node.js TextDecoder 的 BOM 语义](https://nodejs.org/api/util.html#textdecoderignorebom)
