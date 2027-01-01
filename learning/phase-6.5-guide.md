# Phase 6.5：合并付款凭证与 GPU 实验

## 1. 核心概念翻译（CS 类比版）

- **Settlement（结算）**像数据库的 COMMIT。HTTP 502 只能说明调用失败，不能推断前面的转账已回滚。先查链上回执再决定是否重试。
- **Nonce（一次性授权标识）**像一张只可核销一次的票。金额相同并不足以证明这张票已被使用。新签名、新 nonce 仍可能产生第二笔扣款。
- **Rolling window（滚动窗口）**像两个带前缀和的 FIFO 队列。小时和日窗口分别移除过期金额，单次操作均摊 O(1)。这是内存实现；[Phase 8](phase-8-guide.md) 另有跨进程 SQLite 账本。
- **Paired benchmark（配对实验）**像对同一输入切换两种算法。必须复用电路、密钥和样本，用 CUPTI 记录证明区间的 CUDA kernel；只检测到显卡或 HTTP 200 都不够。

## 2. 关键代码精读地图

按下面的顺序追踪一次已经签名的请求：

1. [guardedFetch.ts 第 128–144 行](../packages/guardrail/src/guardedFetch.ts#L128)：提交授权并记录 HTTP 状态。非 200 时，若收到结算响应头，先核实付款再处理失败原因。正文里的哈希不是凭证。
2. [同文件第 146–158 行](../packages/guardrail/src/guardedFetch.ts#L146)：解码并核对网络、付款方、金额和交易哈希格式。响应头是查链的线索，不是成功转账的证明。
3. [agent.ts 第 68–83 行](../packages/client-agent/src/agent.ts#L68)：读取成功回执，只接受目标代币合约发出的匹配转账和授权事件。两者都唯一匹配才把结算写入账本。
4. [同文件第 166–199 行](../packages/client-agent/src/agent.ts#L166)：将核验回调交给支付流程。后续抛错时，有 `charge` 就携带金额和交易哈希抛出 `SettledRequestError`，否则不能宣称已扣款。此处没有退款操作。

## 3. 10 分钟动手实验（Break-It Labs）

在已完成[开发指南](../docs/DEVELOPER_GUIDE.md#run-the-payment-inspector)本地安装、具备 Chromium 运行库和现有模型制品的机器上执行。

**实验 A：让服务在扣款后中断。** 运行 `pnpm --filter @veripay/dashboard build && pnpm run dashboard:e2e`。测试只中断推理或验证接口，代币结算仍在一次性 Anvil 上真实执行。查找两条 `Outage observation`，HTTP 分别是 `[402,502]` 和 `[402,200]`，两者都应记录 `SETTLED_INCOMPLETE` 和 `["-10000","10000"]`。移除响应头的对照测试应显示未确认，不表示一定没有扣款。

**实验 B：混用模式。** 运行 `pnpm run bench:zkml --check-models --paired-dir .cache/invalid`，应看到 `not allowed with argument`。再运行 `pnpm run bench:zkml --devices gpu`，应看到 `require --paired-dir`。两次都应在训练前退出，不能意外写回历史 CPU 数据。单独运行 `pnpm run bench:zkml --check-models` 才会重训检查 ONNX；摘要不同时保留原始基线和独立输出。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **防重放等于支付幂等吗？** 不等于。旧授权不能再用，但再次签名可能产生新授权。业务幂等需要持久请求标识和对账机制。
2. **准确率与 AUC 一致，能证明模型没变吗？** 不能。汇总指标不能唯一确定权重、导出文件或验证密钥；统计复现和制品复现要分别报告。
3. **为什么 CPU 单设备跑通仍不能给出 GPU 加速比？** 它只证明实验管道可用。还缺相同样本、相同制品的 GPU 数据、真实 kernel 及同机冷暖启动对照。

延伸阅读：[EIP-3009 授权转账](https://eips.ethereum.org/EIPS/eip-3009) · [GPU 实验与验收步骤](../docs/HANDOFF.md#配对测量与验收)
