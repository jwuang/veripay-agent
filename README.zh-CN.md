# VeriPay-Agent

[English](README.md) · [观看演示 · 2 分 08 秒](https://github.com/jwuang/veripay-agent/raw/refs/heads/main/docs/media/veripay-demo.mp4) · [一页英文简介](docs/PROJECT_BRIEF.pdf) · [英文技术报告](docs/TECHNICAL_REPORT.pdf) · [中文入门](learning/first-payment.md)

**证明验不过，钱还能拿回来吗？** 买方花 0.01 MockUSDC 购买一次信用风险预测。把证明改动一个字节，本地和链上验证器都能发现错误，但预付款已经转走。换成托管合约，同样的错误会触发退款，买方收回本金。

VeriPay-Agent 是一个可运行的机器学习预测交易原型。TypeScript 客户端负责购买，Python 服务生成 EZKL 证明，Solidity 合约验证证明并记录结果。打开支付面板，可以从第一条 HTTP 402 报价一直追踪到最终余额。

[![支付面板显示三种结果，分别是签名前拦截超额报价、付款后拒收无效证明和成功购买。](docs/media/inspector.png)](https://github.com/jwuang/veripay-agent/raw/refs/heads/main/docs/media/veripay-demo.mp4)

**演示时间轴** · 00:49 证明被改动 · 01:21 托管退款 · 01:29 配对实验 · 01:47 测试网回执<br>
[录屏中的六次操作](docs/media/recorded-session.json) · [手机布局](docs/media/inspector-mobile.png) · [中文字幕](docs/media/veripay-demo.zh.srt) · [英文字幕](docs/media/veripay-demo.en.srt)

## 等到验真再付款，会改变什么？

本地 Anvil 实验共 40 对订单。每对使用相同的链上初始状态、输入和单价。10 对正常交付，另外 30 对分别遇到证明被改动、证明对应其他输入和超时未交付，每类各 10 对。

| 买方结果 | x402 预付 | ERC-20 托管 |
| --- | ---: | ---: |
| 失败后仍被扣款 | 30 / 30 | 0 / 30 |
| 失败订单合计损失的本金 | 0.30 MockUSDC | 0.00 MockUSDC |
| 成功订单每笔总 Gas 中位数 | 933,233 | 967,510 |

成功订单中，托管路径的总 Gas 中位数高 **3.7%**。[早期实验](benchmarks/results-phase10/economics.json)测得的差距为 17.9%。此后本地代币合约开始为评价记录付款凭证，预付路径的开销随之增加。两条路径执行的操作不同。Gas 统计包含各参与方的交易消耗，单独计量。超时订单需要主动发起退款交易。

[40 对原始记录](benchmarks/results-settlement/economics.json) · [分场景对比图](benchmarks/results-settlement/settlement.png) · [失败成本模型](benchmarks/results-settlement/failure_cost.png) · [实验方法与限制](docs/TECHNICAL_REPORT.md#controlled-experiments)

## 从报价到结算

```mermaid
flowchart LR
  A["买方检查报价与收款方"] --> B["x402 预付"]
  A --> C["合约锁定本金"]
  B --> D["客户端核对证明与输入"]
  C --> E["合约核对证明与输入"]
  D --> F["接受或拒收，已付款项维持原状"]
  E --> G["付给服务商或退回买方"]
```

- **购买决策**由[确定性规则](packages/guardrail/src/policyEngine.ts)控制。在[固定的 80 个案例](benchmarks/results/security_bench.json)中，30 个异常请求在签名前被拦截，另有 30 个在付款后被拒收。20 个正常请求均通过。
- **推理验证**使用 12 项模拟钱包特征。[Python 服务](zkml-service/src/app.py)为定点模型的计算生成证明。一份有效证明也可能对应另一笔请求，因此[客户端](packages/client-agent/src/agent.ts)还会比对公开输入。量化后的特征与输出均公开。预测是否准确需要另行评估。
- **支付结算**使用 x402 v2 和 EIP-3009 预付，另设独立的本地 [RiskEscrow 合约](contracts/src/RiskEscrow.sol)做托管对照。证明不涵盖服务商附言。中英文文本规则在[复核集](benchmarks/results-phase14.5/summary.json)中只识别了 12 条异常消息中的 6 条。

## 查看测试网购买凭证

两个项目控制的钱包在 Base Sepolia 上完成了一笔 **0.01 测试 USDC** 的预付购买。网关和证明服务运行在本地，区块浏览器可分别查看[转账交易，区块 77,248,429](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8)和[证明验证交易，区块 77,248,444](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec)。托管对照实验运行在本地 Anvil 上。

同一测试网还保留了[验证器部署](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c)和[首次证明验证](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e)两笔历史交易。

安装 Node.js 22.13+、pnpm 9+ 和 Python 3 后，联网运行以下命令即可只读核对[回执清单](contracts/deployments/base-sepolia-payment.json)，无需连接钱包或签名。

```sh
pnpm install --frozen-lockfile
pnpm run pay:sepolia --verify
```

## 体验项目

- **离线观看** · 用浏览器打开本地的 [docs/portfolio.html](docs/portfolio.html)，保留完整仓库目录以便查看原始记录。点击右上角切换中文，选择四种交付场景对比余额和 Gas。视频附英文合成旁白和中英字幕。
- **亲自操作** · 按[开发指南](docs/DEVELOPER_GUIDE.md#run-the-payment-inspector)准备 Linux 或 WSL2 环境，运行 `pnpm run dashboard:local`。打开[支付面板](http://127.0.0.1:4173)，先点 **Fake proof**，再到 **Escrow** 下对比证明被修改后的余额。
- **深入了解** · [从五个请求理解支付流程](learning/first-payment.md) · [中断后如何找回锁定的本金](learning/phase-12-guide.md) · [单个 CPU 证明服务的 500 次购买](benchmarks/results-phase14/fig_load.png)
