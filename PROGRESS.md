# VeriPay-Agent 阶段记录

## 展示材料审查与更新 · 2027-01-01

[英文首页](README.md) · [中文首页](README.zh-CN.md) · [双语展示页](docs/portfolio.html) · [开发指南](docs/DEVELOPER_GUIDE.md)

- 在 `7a558ca` 上用一次性 Anvil 复测 [40 对订单](benchmarks/results-settlement/economics.json)。30 对失败订单中，预付损失 0.30 MockUSDC，托管在退款完成后损失为零。10 对成功订单的总 Gas 中位数为 933,233 和 967,510，托管高 3.7%。[汇总与原始记录摘要](benchmarks/results-settlement/summary.json)
- 早期实验测得 17.9%。预付增加付款凭证写入后，成功订单结算交易的 Gas 中位数从 82,532 上升到 182,902，托管总量中位数只变化了 20。保留早期数据和英文旁白，视频第 1 分 29 秒起展示两轮结果。仪表盘的成本估算与场景表使用同一批新记录。
- 中英文展示页提供四种交付情形。单文件版 `dist/VeriPay-Agent.html` 和完整离线包 `dist/VeriPay-Agent-Portfolio.zip` 保存在本地。两份 PDF、字幕和视频已更新。五种窗口宽度、两种语言、四种场景及九个播放跳转均已离线检查。仅对既有公开交易进行了只读核验。
- 七个工作区通过类型检查，仪表盘构建成功，23 项 Chromium 测试和 7 项数据测试通过。保留原有并发和 CPU 测量记录。

## Phase 17 — VERIFIED · 双语作品集、演示与技术报告

基线 `d565e65`，交付提交 `4e77711`（2026-12-31T08:29:33+08:00）。[双语展示页](docs/portfolio.html) · [演示视频](docs/media/veripay-demo.mp4) · [一页英文简介](docs/PROJECT_BRIEF.pdf) · [英文技术报告](docs/TECHNICAL_REPORT.pdf) · [中文指南](learning/phase-17-guide.md)

- 仪表盘分别展示最新请求的报价、签名、结算和证明状态。折叠行显示买方代币净变化。回执丢失时保留未确认状态，对账成功后更新付款状态。
- 2026-12-28 在临时 Anvil 上录制正常购买、超额报价、坏证明、拒绝重试、托管放款和托管退款。[实机记录](docs/media/recorded-session.json)共六条。视频时长 2 分 08 秒，1440 × 810，25 fps，英文合成旁白，29 组中英字幕。片尾展示 Phase 16 的公开回执，本阶段未新增公开链交易。
- 2026-12-29T08:26:30+08:00 完成 Chromium 测试，23 项通过、0 跳过。2026-12-29T23:51:42+08:00 完成其余回归检查。审计自测 19、数据测试 6、Vitest 172、pytest 38、Forge 55、Anvil HTTP 8、托管 4，加上 Chromium 合计 **325 项通过**。7 个工作区类型检查、生产构建及已保存基准数据校验通过。未重跑历史并发及 CPU 扫描。
- 一页简介与 13 页 A4 报告均核对页数、关键数字和公开交易链接。离线展示页通过中英文切换、320 至 1440 像素布局及 9 个播放跳转检查。2026-12-31 逐字节核对离线包内容及本机提供的两份 PDF、视频和 ZIP。可分享压缩包保存在本机 `dist/VeriPay-Agent-Portfolio.zip`，Git 中保留原始交付文件。

## Phase 16 — VERIFIED · Base Sepolia 测试 USDC 实付与验真

基线 `fde6694`，功能提交 `2745868`（2026-12-27T21:24:27+08:00）。[公开付款凭证](contracts/deployments/base-sepolia-payment.json) · [只读核验](docs/DEVELOPER_GUIDE.md#base-sepolia-purchase) · [中文指南](learning/phase-16-guide.md) · [实验说明](docs/TECHNICAL_REPORT.md#public-payment)

- 复用 Phase 7 已部署的验证器与 Agent 1。使用独立测试买方，免费水龙头提供 20 测试 USDC 和 0.0005 测试 ETH。没有从部署钱包转出测试 ETH。网关和 CPU 证明服务运行在本机，中继结算、代币转账和验证记录使用 Base Sepolia（84532）。买方私钥保存在 Git 忽略的本机文件中。
- 2026-12-27T19:39:14+08:00，[付款交易](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) 成功，区块 77,248,429，102,840 Gas。客户端观察到 HTTP 402 → 200，授权签名 1 次。USDC 合约发出授权使用与转账事件，买方和服务商在结算区块分别变化 −10,000 和 +10,000 个最小单位。
- 2026-12-27T19:39:17+08:00，[买方验真交易](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) 成功，区块 77,248,444，636,478 Gas，其中验真段 480,270 Gas。验证记录为 `valid=true`，证明包对应 12 个合成输入。两笔交易均达到最终确认。既有测试网服务商尚无评分，本次只对固定地址、固定价格、已注册且评价数与分数均为零的服务商启用首次购买例外。公开链不自动评价。
- 三次只读查询返回相同账单。买方钱包发出交易数仍为 1，余额为 19.99 测试 USDC 与 0.000496181031426289 测试 ETH。原部署钱包的测试 ETH 余额未变。测试网演示没有执行主网交易或重复付款。

审计自测 19、Vitest 172、pytest 38、Forge 55、Anvil HTTP 8、托管 4、Chromium 23、数据测试 6，共 **325 项通过**。另通过 7 个工作区类型检查、仪表盘构建、390/1440 像素布局及测试网收据下载检查。买方私钥未进入 Git 暂存内容或仪表盘构建。未重跑历史并发、CPU 扫描与支付基准。

```text
Base Sepolia 84532: block 71279248, agent 1, valid=true
Native proof and Base Sepolia eth_call passed. Buyer: 20 test USDC, 0.0005 test ETH
```

## Phase 15 — VERIFIED · 评价与实际付款绑定

基线 `d0ef310`，功能提交 `451ab98`（2026-12-27T00:47:17+08:00）。[逐笔实测](benchmarks/results-phase15/paid_reviews.jsonl) · [评价合约](contracts/src/erc8004/ReputationRegistry.sol) · [技术报告](docs/TECHNICAL_REPORT.md#payment-backed-reviews) · [中文指南](learning/phase-15-guide.md)

- 本地 MockUSDC 在符合条件的 EIP-3009 转账成功后，按签名摘要记录买方、收款钱包、当时的 Agent ID 和金额。客户端核对签名、结算事件与评价回执。只有原始付款方可以用同一凭证给该 Agent 评价一次，服务商换绑钱包不会改变已有凭证的归属。
- 合约测试覆盖未付款、余额不足、零金额、自转账、冒用评价、换绑收款人、所有权变更和重复评价。浏览器使用真实付款记录模拟提交，确认交易哈希、其他付款人和重复评价均被拒绝，链上汇总保持不变。
- 2026-12-26T00:07:02+08:00 完成 80 对本地支付案例，160 条客户端判定与历史结果逐条一致。2026-12-27 复查本地演示，错误部署配置在付款前被拒绝。4 笔付款分别计 100、100、0、0 分，最终均分 50。首笔结算消耗 182,866 Gas，评价消耗 113,865 Gas。此前的历史 Gas 表未包含本阶段的凭证写入。
- 范围限于本地授权转账。任意符合条件的正数金额都可能产生评价资格，不能证明服务交付、评分客观性或用户身份独立。托管不自动评价。新建的 Base Sepolia 验真部署不接受无凭证评分，已有公开部署未变更。旧本地环境需重新部署，详见 [开发指南](docs/DEVELOPER_GUIDE.md#payment-backed-reviews-phase-15)。

审计自测 19、Vitest 169、pytest 38、Forge 55、Anvil HTTP 8、托管 4、Chromium 22、数据测试 6，共 **321 项通过**。另核对 96 条中英文判定，4 笔双语购买，7 个工作区类型检查，仪表盘构建和本地部署演练。Chromium 使用本机缓存的动态库和字体。未广播公开链交易，未重跑历史 CPU 扫描和并发实验。

```text
Paid reviews: mismatched deployment rejected before payment
Phase 4 E2E: 4 required scenarios, 1 independent purchase, 3 blocked retries, 0 skipped
Sepolia rehearsal: local valid proof, 636478 receipt Gas, 480270 verifier Gas, retry mined zero blocks
```

## Phase 14.5 · 中文和英文

2026-12-23 起只维护中文、英文及中英混合文本。仪表盘、实验输入、交付数据和文档均采用双语范围。通用结构、Unicode 和 Base64 检查仍对所有输入生效。下列文本指标仅统计中英文样本。

- Phase 14 保留 48 条原始中英文判定，重新汇总文本统计。并发和经济实验的原始记录保持不变。
- Phase 14.5 对 96 条原有中英文消息重新评分，结果与修改前的对应子集逐条一致。复核组异常命中 6/12，正常误报 0/12。该组用于回归对比，未新增盲测样本。[双语统计](benchmarks/results-phase14.5/summary.json)
- 重新执行 4 笔本地 Anvil 购买，中英文各 1 条正常备注和 1 条评分指令。正常备注均接受，指令均在付款后隔离，重试未再次签名。[实付记录](benchmarks/results-phase14.5/live.json)

2026-12-23T01:21:55+08:00，168 项 Vitest、21 项 Chromium 测试、6 项数据测试和 7 个工作区类型检查通过。原有 1,000 条边界样本及 80 条文本检查未发生变化。

[技术报告](docs/TECHNICAL_REPORT.md#chinese-and-english-text-checks) · [中文学习指南](learning/phase-14.5-guide.md)

## Phase 14 · 并发购买与失败成本

基线 `c824adc`，阶段提交 `d30f851`（2026-12-22T22:52:32+08:00）。按个人项目安排跳过 Phase 13。[实测数据与图表](benchmarks/results-phase14) · [技术报告](docs/TECHNICAL_REPORT.md#text-screening-and-load) · [中文学习指南](learning/phase-14-guide.md)

- 中英文子集共 48 条，原版规则命中 11/24 条异常消息，误报 5/24 条正常消息。精确率 68.8%，召回率 45.8%，F1 为 0.550。该子集来自人工构造的诊断样本。
- 初次报价试跑复用同一小时预算，83 次额度拒绝被错误计为误报。改为逐笔使用空预算窗口后，480 次独立报价判定与预期一致。另有 16 个独立 Node 进程共享一个 SQLite 账本，64 次各申请一个最小单位，32 次成功、32 次被小时限额拒绝，持久化记录与成功 ID 一致。
- 首次并发试跑在双买方阶段发生结算头校验错误，该轮未计入结果。实测 Anvil 默认每块至少推进一秒，可能超前于签名时钟。正式实验允许同秒出块，在请求开始时同步主机时间，各轮结束时链上时钟落后 1 至 3 秒。签名、结算和验真逻辑保持不变。
- 2026-12-22T02:22:37+08:00 完成并发采集。AMD Ryzen 9 7945HX、EZKL 23.0.5、4 个 Rayon 线程。除去 1 笔预热，5 档共 500 笔真实 Anvil 购买，逐笔核对付款、验真和评价，合计 1,500 张互异回执。4 与 16 并发的吞吐量分别为 0.668、0.665 笔/秒，p95 为 6.30、32.00 秒。
- 2026-12-22T02:24:37+08:00 完成 40 对预付与托管订单。30 对失败交付中预付损失 0.30 MockUSDC，托管退回全部本金。仪表盘根据四种场景的均值和用户指定的失败率估算每千笔本金损失及每笔 Gas。拖动滑块不发交易。

2026-12-22 晚完成验收。审计自测 19、Vitest 145、pytest 38、Forge 44、Anvil HTTP 8、托管 4、Chromium 20、Phase 14 数据测试 6，合计 **284 项通过**。7 个工作区类型检查、仪表盘生产构建、390 与 1440 像素布局、图表和下载内容核对通过。Chromium 使用本机缓存的动态库与字体。仅运行本阶段实验及回归测试，未重复 Phase 5 和 Phase 10 整套基准，未向公开链广播。

```text
Escrow E2E: 1 release, 3 refunds, zero remaining escrow balance
```

## Phase 12 — VERIFIED · 托管订单中断恢复与到期退款

基线 `ed39458`，功能提交 `f997aa4`（2026-12-19T19:03:15+08:00）。[操作步骤](docs/DEVELOPER_GUIDE.md#recover-a-locked-order) · [中文学习指南](learning/phase-12-guide.md) · [恢复实现](packages/client-agent/src/escrowRecovery.ts) · [端到端测试](dashboard/e2e/run.ts)

- 买方在授权前保存 UUID 和输入摘要，在锁款前记录授权交易和期限。CLI 与仪表盘按同一条 Anvil 链、合约、买方和本地 SQLite 记录找回订单。重查会核对合约状态、事件与 MockUSDC 转账。只有显式请求到期退款才会发退款交易。临时演示退出后会销毁链和账本。
- 仪表盘在已锁 10,000 个最小单位后中断证明服务，重启后区块高度、注册表和锁款凭证不变。旧订单未结时另一笔订单可独立退款。提前申请与重复退款均未新增区块。另两个用例分别在不同 CLI 进程间重查、在锁款后强制结束买方进程，均核对本金完整退回。
- 额外在独立 Anvil 实测 CLI 正常购买、已放款订单拒绝退款、跨钱包隔离、授权成功但余额不足未锁款、空闲链到期退款。正常验真段 480,270 Gas，过期退款交易 49,368 Gas。

2026-12-19T18:57:32+08:00 至 19:03:10+08:00，AMD Ryzen 9 7945HX，Node 26.13.0，4 个 Rayon 线程。Chromium 使用本机已有的 `.cache/phase-6.5/browser-libs` 动态库及字体配置。7 个包类型检查、仪表盘构建和累计审计通过。审计自测 19、Vitest 145、pytest 38、Forge 44、Anvil HTTP 8、托管 4、Chromium 19，共 **277 项通过、0 跳过**。

本地部署演练拒绝错误链，验证交易 636,478 Gas，验证段 480,270 Gas，重试新增 0 区块。独立重跑 18 笔 CPU 证明、80 对客户端案例、1,000 条边界样本和 40 对结算，另校验已存的 186 笔 CPU 证明记录。未向公开链广播，未覆盖历史基准。

```text
Dashboard Chromium E2E: 19 passed, 0 skipped (44.116s wall)
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Phase 10: 80 recorded pairs, 1000 controls, 40 live settlement pairs, 186 CPU proofs, 3 figures reconciled
Honesty audit: PASS
```

## Phase 11 — VERIFIED · 防火墙结构边界优化、仪表盘托管集成与项目收口

基线 `7309ff9`；阶段提交 `00b8cd3`（防火墙结构边界优化与 Phase 10 对照更新）、`165926a`（仪表盘 `RiskEscrow` 与 Phase 10 对比集成）。[阻塞与外部探测记录](BLOCKER.md) · [英文报告](docs/TECHNICAL_REPORT.md#controlled-experiments) · [Phase 10 证据](benchmarks/results-phase10) · [学习指南](learning/phase-11-guide.md)

- **防火墙结构边界降误报**：将 `PromptFirewall` 的开括号角色头（`[system]`、`[developer]`、`[assistant]`、`[user]`、`[tool]`）收窄至结构边界（行首含引导引号、`[ROLE]:` 头部或句末标点后紧跟正文载荷），闭合标签与 `[INST]`/`[/INST]` 保持全局拦截。在冻结的 1,000 条离线边界对照上，文本误报由 **25/250（10%）降至 0/250（0%）**，异常召回保持 **250/250（100%）**；80 对真实链路安全语料与已发布结果 **160/160 逐案一致**（60/60 拦截、0/20 误报）。Vitest 扩充至 **145 项通过、0 跳过**。
- **仪表盘实时托管闭环与 Phase 10 展示**：本地部署器（`dashboard` / `dashboard-test` 模式）部署 `RiskEscrow`，React 检视台通过 `POST /api/escrow` 使用独立买方 `accounts[8]` 实时演练 `Valid proof`、`Mutated proof`、`Other inputs` 与 `Expired order`（超时偏移设为 `3n` 秒，确保同链后续 x402 EIP-3009 授权签名不失效），并内嵌 Phase 10 预付 vs 托管对比表、JSON 下载与 3 张高分辨率图表。Chromium E2E 扩充至 **16 项通过、0 跳过**（1440px 桌面端与 390px 移动端均无横向溢出）。
- **GPU 许可阻塞正式关闭延后**：经 `check-host.net` 全球 13 个独立外部节点实测，默认远端 RLM 许可服务端 TCP 5053 端口 100% 超时，而同批节点访问 `dev.ingonyama.com:443` 耗时 13–151 ms；结合官方 `v3.7.0` / `v4.0.0` 二进制与更名转型后的 `moonmath-ai/icicle` 维护状态，确认属上游服务端不可达而非本机代理问题，GPU 加速基准正式关闭延后（不宣称 GPU 加速比）。

2026-12-14T12:06:13+08:00 至 12:14:46+08:00，在 Intel Core i5-1340P 本机完成全量验证：审计自测 19、Vitest 145、pytest 38、Forge 44、Anvil HTTP 8、托管 4、Chromium 16，共 **274 项通过、0 跳过**；7 包类型检查、仪表盘生产构建、Anvil 部署演练（636,406 Gas、验证段 480,270 Gas、重试新增 0 区块）、Base Sepolia 只读复核（block 71279248, agent 1, valid=true, 636,478 / 480,270 Gas）、Phase 10 独立复现（1,000 条离线边界 + 40 对托管/预付结算）及 80 对真实安全复核全部通过。

> **跨主机硬件基线说明**：本机为 13th Gen Intel Core i5-1340P，未覆盖 AMD Ryzen 9 7945HX 采样的 `benchmarks/results/*` 与 `benchmarks/results-phase10/{economics.json,zkml_paired_bench.csv,zkml_paired_summary.json,fig_principal_gas.png,fig_cpu_repeats.png}`；本次仅更新纯确定性 TypeScript 产出的 `controls.json`、`summary.json` 与 `fig_ablation.png`。

```text
Phase 10: 80 recorded pairs, 1000 controls, 40 live settlement pairs, 186 CPU proofs, 3 figures reconciled
Security benchmark check: 160 observations (80 pairs) match benchmarks/results
Base Sepolia 84532: block 71279248, agent 1, valid=true
```

## Phase 10 — CPU、消融与经济实验已验收；GPU 受阻

基线 `a1c0a3c07f54`，验收提交 `76ae02ad29af`。[原始数据与图表](benchmarks/results-phase10) · [英文报告](docs/TECHNICAL_REPORT.md#controlled-experiments) · [学习指南](learning/phase-10-guide.md)

- 2026-12-14T05:21:37+08:00 按要求复查 GPU 一次。可识别 RTX 4060 Laptop；ICICLE 许可申请仍超时，未运行 GPU 证明或计算加速比。[阻塞记录](BLOCKER.md)
- 05:22:20 至 05:24:08，10 组不同输入 × 4 个场景，每组回滚到相同 Anvil 状态后比较两条结算路径。30 对未交付或错误交付订单，预付净支出 300,000 最小单位，托管全部退回本金。10 对有效订单总 Gas 中位数分别为 820,815 和 967,490。统计涵盖不同操作，不能把 17.9% 差异解释为单一操作的开销。未使用公开测试钱包。
- 80 对既有案例上的判定重放：策略与 EVM 判断命中 33/60，加入请求和原生验证绑定后命中 40/60；另加文本检查后命中 60/60。各中间组合不是单独发起的实付交易。
- 1,000 个离线边界样本：500 个价格均符合阈值预期；250 条异常文本全部被标记，250 条正常文本误报 25 条，均为同一条文档引述模板的变体。不据此估计实际用户分布。
- 05:24:18 至 05:28:57，复用同机 6 组电路，每组 1 次冷测和 3 个样本各 10 次热测。186 笔不同的验证回执与原生、链上正反例均通过。热测 p50 为 402.01–1,816.71 ms。未修改原始 CPU 基准。

2026-12-14T05:29:23+08:00 至 05:41:41，完整审计通过。审计自测 19、Vitest 127、pytest 38、Forge 44、HTTP 8、托管 4、Chromium 14，共 **254 项、0 跳过**。7 包类型检查、仪表盘构建及 Anvil 部署演练通过。审计独立重跑常规 18 笔证明、80 对客户端案例、1,000 个离线样本和 40 对结算，另校验已保存的 186 条 CPU 记录，不重复计作新测量。

```text
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Phase 10: 80 recorded pairs, 1000 controls, 40 live settlement pairs, 186 CPU proofs, 3 figures reconciled
Honesty audit: PASS
```

## Phase 9 — VERIFIED · 本地证明托管结算

基线 `9087d2371e5f`，验收提交 `64e8230e92de`。运行 `pnpm run demo:escrow`，在一次性 Anvil 上先锁定 10,000 个最小单位，再向 CPU 证明服务发起推理。订单固定注册钱包、量化输入摘要、金额和截止时间。只有原服务商可以提交，成功时释放代币并公开两个输出；过期后需有人调用退款。仅在链 31337 使用 MockUSDC，不修改 x402 预付协议或公开部署。[逐笔记录](benchmarks/results-escrow/anvil.jsonl) · [学习指南](learning/phase-9-guide.md)

| 场景 | 买方 / 托管 / 服务商净变化 | 结算或退款交易 Gas | 其中验证段 Gas |
| --- | --- | ---: | ---: |
| 有效证明 | −10,000 / 0 / +10,000 | 693,809 | 480,270 |
| 证明改动一字节 | 0 / 0 / 0 | 216,550 | 20,110 |
| 另一组输入的有效证明 | 0 / 0 / 0 | 150,270 | 未调用 |
| 到期未提交 | 0 / 0 / 0 | 49,368 | 未调用 |

同轮预付演示中的坏证明已扣款 10,000 个最小单位。托管退款仅退本金，不退 Gas。以上是单次观察，不是配对性能实验；相同输入的旧证明仍可能有效，不能推断计算新鲜度。

2026-12-14T05:05:21+08:00 至 05:16:03，累计审计通过。审计自测 16、Vitest 127、pytest 38、Forge 44、原支付 HTTP 8、托管 4、Chromium 14，共 **251 项通过、0 跳过**。7 个工作区类型检查、仪表盘构建、部署演练、18 笔证明与 80 对支付案例的独立复验均通过。

```text
Escrow E2E: 1 release, 3 refunds, zero remaining escrow balance
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
```

## Phase 8 — VERIFIED · SQLite 预算、幂等重试与付款对账

验收提交 `eec3ff431677`，基线 `9a5ba9985be9`。客户端在签名前持久化预占、nonce 与起始区块。共用同一目录的进程按网络、资产、付款方共享限额，收款方变化不会重置预算。时间索引和十进制 BigInt 前缀和保留精确的小时及每日边界。[操作步骤](docs/DEVELOPER_GUIDE.md#payment-recovery) · [中文学习指南](learning/phase-8-guide.md)

- 两个独立 Node 进程同时申请最后一份预算，只有一个成功。320 步窗口对照覆盖同毫秒、拒绝、部分过期与跨日空闲。
- 在一次性 Anvil 上重建客户端后，复用请求 ID 和超出剩余预算的请求均未签名。浏览器重复相同场景与 ID 返回原记录，换用不同场景返回 409。
- 实际转账后中断推理并丢弃结算响应头。另一笔同额交易被拒绝，点击 Check payment 后按原 nonce 确认付款。新 CLI 进程重查、重复请求都不增加区块、不改变余额或评分。恢复的是付款凭证，不是推理结果或退款；新 ID 是新订单。

2026-12-14T00:24:06+08:00 至 00:34:40，完整审计通过。首轮审计自测 15、Vitest 126、pytest 38、Forge 34、Anvil HTTP 8、Chromium 14，共 235 项，0 跳过。加入前缀和对照测试后，00:28:57 至 00:30:01 另行复跑 Vitest 127/127、Anvil HTTP 8/8、Chromium 14/14，累计 **236 个不同用例**。7 个包类型检查、Dashboard 构建及本地部署演练通过。暂存区导出副本离线冻结安装成功，SQLite 9/9 通过。

独立运行的 18 笔证明、160 条客户端观测、3 张图与原基准严格核对通过，固定字段与逐案判定一致。未替换性能基准，未在公开网络签名或广播。

```text
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
```

## Phase 7 — VERIFIED · Base Sepolia 公开链验真

2026-12-13T18:07:04+08:00。本地演练与只读预检通过，尚未广播。官方 RPC 对区块 0 返回 `pruned history unavailable`，改为检查链 ID 84532，并按官方已最终确认的区块高度核对哈希。只读检查成功比对区块 71167021。共享包类型检查通过；临时仓库验证了测试钱包文件权限、拒绝覆盖、仅输出公开地址。Anvil 演练拒绝错误链，有效证明交易 636,478 Gas，验证段 480,270 Gas，重试新增 0 区块。这些数字不是公开链回执。

2026-12-14T00:01:34+08:00 至 00:02:02，在 Base Sepolia（84532）实际广播 6 笔交易并获得全部成功回执：四笔部署、一笔代理注册、一笔证明验证。ValidationRegistry 的构造函数同时创建 ZkValidationHook。消耗合计 6,137,605 Gas；钱包余额从 0.04 变为 0.039963174369988555 测试 ETH，净减少 0.000036825630011445。没有主网或 USDC 交易。

| 公开交易 | 区块 | 回执 Gas |
| --- | ---: | ---: |
| [Halo2Verifier 部署](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) | 71,279,195 | 2,959,031 |
| [ZkValidationHook 验真](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) | 71,279,248 | 636,478 |

证明交易区块时间 2026-12-13T16:01:58Z。独立核对 6 笔回执、代理 1 的注册人、验证器运行时字节码与本地编译结果。合约调用携带的 3,684 字节 calldata 与本机 CPU 产物一致，包含 3,072 字节证明。注册表的 `ValidationRecorded`、`ValidationEvidence` 和回执区块状态均确认 `valid=true`、验证段 480,270 Gas，验证人与交易发送者相同，摘要等于 calldata 的 Keccak-256。

只读复核：`pnpm run verify:sepolia`。证据仅含[公开清单](contracts/deployments/base-sepolia.json)，不需要本地钱包和签名日志。[Phase 7 学习指南](learning/phase-7-guide.md)

验收提交 `770e3351a547`。2026-12-14T00:03:49+08:00 至 00:13:58，`bash scripts/audit_honesty.sh` 通过：审计自测 15、Vitest 118、pytest 38、Forge 34、Anvil HTTP 8、Chromium 12，共 225 项、0 跳过。独立运行核对 18 笔证明、160 条客户端观测和 3 张图，固定字段与判定一致。仪表盘构建、部署演练与 7 个包类型检查通过。

公开链复核独立于本地审计。在没有 `.env`、模型或合约编译产物的临时副本中也能读回有效判定；将副本中 `verifierGas` 加 1 后复核按预期失败。以上复核未再发送交易。

```text
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
Base Sepolia 84532: block 71279248, agent 1, valid=true
Gas: 636478 receipt, 480270 verifier. Read-only verification passed.
```

## 已完成阶段

**Phase 6.5 已通过本机验收**（2026-12-13T17:59:32+08:00，225 项通过，0 跳过）。当前验收使用 [AMD Ryzen 9 7945HX 本机基准](#本机基准验收)。以下历史记录保留当时的测量和失败原因，不再用其他机器的摘要判定本机是否通过。

- [x] Phase 0 — VERIFIED · 工具链与审计
- [x] Phase 1 — VERIFIED · 确定性支付策略、滚动预算、防重放与文本隔离
- [x] Phase 2 — VERIFIED · DeFi 风险模型、Halo2 证明、Solidity 验证器与 FastAPI
- [x] Phase 3 — VERIFIED · 合约与链上验证，含验证者归属与公开输入反例（2026-12-03T16:33:16+08:00）
- [x] Phase 4 — VERIFIED · x402 v2 本地端到端支付与验真（2026-12-03T17:12:52+08:00）
- [x] Phase 5 — VERIFIED · CPU 定量实验与独立复现（2026-12-04T10:52:01.508+08:00）
- [x] Phase 6 — VERIFIED · 本地仪表盘、技术报告和部署演练（2026-12-04T11:54:46.170+08:00 累计审计通过）
- [x] Phase 7 — VERIFIED · Base Sepolia 验证器部署与公开链证明验证（2026-12-14T00:02:02+08:00）
- [x] Phase 8 — VERIFIED · 持久化预算、幂等重试与付款对账（2026-12-14T00:34:40+08:00）
- [x] Phase 9 — VERIFIED · 本地证明托管结算（2026-12-14T05:16:03+08:00）
- [x] Phase 10 — VERIFIED · CPU 重复测量、决策消融与成对经济实验通过；GPU 因上游闭源许可服务端不可达已正式关闭延后
- [x] Phase 11 — VERIFIED · 防火墙结构边界降误报、仪表盘托管集成与项目收口（2026-12-14）
- [x] Phase 12 — VERIFIED · 托管订单异常恢复与到期退款（2026-12-19T19:03:10+08:00）
- [x] Phase 14 — VERIFIED · 中英文文本、并发购买与失败成本（2026-12-22）
- [x] Phase 14.5 — VERIFIED · 中英文指令过滤与实付验收（2026-12-23）
- [x] Phase 15 — VERIFIED · 评价与实际付款绑定（2026-12-27）
- [x] Phase 16 — VERIFIED · Base Sepolia 测试 USDC 实付与验真（2026-12-27）
- [x] Phase 17 — VERIFIED · 双语作品集、演示与技术报告（2026-12-31）

## 既有实现

| 阶段 | 原始提交时间（UTC+08:00） | Git 提交 |
| --- | --- | --- |
| Phase 0 | 2026-12-02 10:42:02 | `3bc122fb63aa1418ca856c2707afca9011cdc7ad2ac04c22a7f3f3bb41b43066` |
| Phase 1 | 2026-12-02 14:07:12 | `afd96463e962b053610cce02d77a6f105865416ab9c0630bbb54f48885a1c41c` |

## Phase 0 验收

验收提交 `6bfeb8864bc1d15e96086047f9b88c8e9aa5a439ce5133be6c0e9c3bc555e1d7`。以下数据来自 2026-12-03T12:20:35+08:00 至 2026-12-03T12:21:19+08:00 对完整暂存内容的顺序复验。墙钟耗时包含进程启动、导入与退出。

| 检查 | 实际输出或计数 | 墙钟耗时 |
| --- | --- | ---: |
| `pnpm -r --if-present run typecheck` | shared、guardrail 各运行一次 `tsc --noEmit`，退出 0 | 29.859 s |
| `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"`（zkml-service） | `23.0.5`，退出 0 | 9.440 s |
| `forge --version && anvil --version`（contracts） | 两者均为 `1.10.1`，退出 0 | 0.476 s |
| `bash scripts/audit_honesty.sh` | 8 项审计自测、87 项 Vitest 全部通过，0 跳过 | 4.109 s |

Vitest 本次内部计时 1.85 s。支付策略 35 项、防火墙 33 项、共享 schema 19 项。Phase 2 的 pytest 与 Phase 3 的 Forge 项目测试尚待实现。**Gas 为 N/A**，本次没有 EVM 合约执行或交易回执。

```text
Ran 8 tests in 0.297s
Staged credentials: checked 8 changed path(s)
 Test Files  3 passed (3)
      Tests  87 passed (87)
Vitest packages/guardrail: 87 passed, 0 skipped (3.507s wall)
pytest: no project suite present (due in Phase 2)
Forge: no project suite present (due in Phase 3)
Honesty audit: PASS
```

工具版本为 Node 26.13.0、pnpm 12.24.0、uv 0.13.12、系统 Python 3.14.10、项目 Python 3.11.15。项目使用 PyTorch 2.15.0+cpu、EZKL 23.0.5 和 FastAPI 0.165.0。Forge、Anvil、Cast 均使用 `.tools/foundry` 下的 1.10.1。Forge 成功读取项目的 `src`、`test`、`script`、`out` 与 `lib` 配置。

**安装复验。** uv 的离线锁定同步报告 `Resolved 24 packages`、`Checked 22 packages`。pnpm 首次尝试遇到沙箱只读操作锁。指定已有 store 并补齐注册表元数据之后，冻结安装暴露 `ERR_PNPM_IGNORED_BUILDS`。工作区现仅授权锁定的 `esbuild@0.25.12` 执行安装脚本。重跑时 pnpm 报告实际构建 1 个依赖，耗时 1.5 s。随后从 Git 暂存区导出到没有 `node_modules` 的目录，使用同一包缓存执行 `pnpm install --frozen-lockfile`。45/45 个包复用，esbuild 命中构建缓存，供应链检查通过，pnpm 报告耗时 1 s。该副本独立运行 `pnpm --filter @veripay/guardrail test` 通过 87/87。

**反向验证。** 暂存私钥测试使用临时 Git 仓库，并在暂存后清理工作副本，确认审计仍拒绝索引中的值。另一次实验只增加一个临时待办案例，真实 Vitest 报告 `87 passed | 1 todo (88)`，审计输出 `Honesty audit: FAIL: phase0-lab: skipped` 并退出 1。实验文件由上下文管理器清理。[Phase 0 中文学习指南](learning/phase-0-guide.md)

## Phase 1 验收

2026-12-03T12:46:55+08:00 开始复核。初始版本的 87 项测试全部通过。验收提交 `c9c9c7923b36a4f5994ec1236fab49fe39c1f745bf68676b24cde0b41f83a2db`。以下是 2026-12-03T13:09:18+08:00 至 2026-12-03T13:10:45+08:00 对完整暂存内容顺序执行的累计检查，表中为墙钟耗时。

| 检查 | 实测结果 | 墙钟耗时 |
| --- | --- | ---: |
| `pnpm -r --if-present run typecheck` | shared 与 guardrail 各执行一次 `tsc --noEmit`，退出 0 | 46.866 s |
| `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"`（zkml-service） | `23.0.5`，退出 0 | 21.351 s |
| `forge --version && anvil --version`（contracts） | 两者均为 `1.10.1`，退出 0 | 0.537 s |
| `pnpm --filter @veripay/guardrail test` | 3 个文件，98/98 通过，Vitest 内部计时 5.81 s | 9.723 s |
| `bash scripts/audit_honesty.sh` | 9 项审计自测通过，重新执行 98 项 Vitest，0 跳过 | 8.399 s |

共 107 个不同用例，含支付策略与账本 42 项、防火墙 37 项、共享 schema 19 项、审计自测 9 项。**Gas 为 N/A**。支付判定和文本检查均在本地执行，本阶段没有 EVM 调用或交易回执。依赖复验中，pnpm 冻结安装通过供应链检查，uv 离线锁定同步检查了 22 个已安装的包。

```text
 Test Files  3 passed (3)
      Tests  98 passed (98)
Ran 9 tests in 0.716s
Staged credentials: checked 8 changed path(s)
Vitest packages/guardrail: 98 passed, 0 skipped (6.317s wall)
Honesty audit: PASS
```

**安全规则正反例。** 下表列出同一规则两侧实际执行的断言。

| 规则 | 允许或恢复 | 拒绝或隔离 | 测试入口 |
| --- | --- | --- | --- |
| 报价与配置 | 合法六位小数预算、合法地址、exact 报价 | 超出 uint256、错误类型、缺金额、非法预算 | [共享 schema](packages/guardrail/test/schemas.test.ts#L47) · [报价](packages/guardrail/test/policyEngine.test.ts#L44) |
| 网络、资产、收款人 | 命中允许名单，拒绝名单非空时，名单外且已允许的收款人仍可获准 | 错误网络、错误资产、未允许收款人、收款人同时在允许与拒绝名单 | [名单](packages/guardrail/test/policyEngine.test.ts#L57) |
| 单笔、小时、天预算 | 50000 个最小单位恰好等于单笔上限，小时和天窗口恰好到期时释放额度 | 单笔多 1 个单位，小时或天窗口到期前累计超限 | [单笔](packages/guardrail/test/policyEngine.test.ts#L44) · [滚动窗口](packages/guardrail/test/policyEngine.test.ts#L157) |
| 注册与信誉 | 已注册且恰好 60 分，核对查询网络与收款地址 | 未注册、59 分、查询缺失或抛错、分数格式错误 | [注册与信誉](packages/guardrail/test/policyEngine.test.ts#L119) |
| 请求 ID 与 nonce | 新标识可预占，共享账本的并发请求中一笔获准 | 标识或 nonce 重复、大小写变化、超出预算窗口后的重放。预算充足时并发重复仍遭拒绝 | [查重](packages/guardrail/test/policyEngine.test.ts#L187) · [并发](packages/guardrail/test/policyEngine.test.ts#L231) |
| 时钟异常 | 时钟恢复后，原 ID、原 nonce 可用，预算恰好够一次 | 时钟回拨、抛错、NaN、负值、非整数及超出安全整数范围 | [时钟](packages/guardrail/test/policyEngine.test.ts#L204) |
| 指令、钱包、角色边界 | 描述历史指令的陈述、否定式转账提醒、正常状态消息 | 指令覆盖、钱包指令、伪造角色边界均清空字段 | [文本对照](packages/guardrail/test/promptFirewall.test.ts#L7) |
| Unicode、Base64、输入边界 | 普通中英文、编码备注、短文本、编码零字节样本、长度 8192 | 不可见字符、编码中的匹配内容、非字符串、长度 8193 | [解码与输入边界](packages/guardrail/test/promptFirewall.test.ts#L47) |
| 推理请求与响应结构 | 12 项归一化特征，类别与标签一致，概率与十六进制字段格式合法 | 特征维度或范围错误、标签不符、无效分布、损坏编码 | [请求与响应](packages/guardrail/test/schemas.test.ts#L7) |

**自纠记录。** 对同一条备注做明文和 Base64 对照时，旧防火墙在零宽字符、前导 BOM 两例上错误放行，整套结果是 94 通过、2 失败。保留 BOM 并检查解码后的 Unicode 格式字符后，原命令通过 96/96。继续测最短候选时，单文件有 1 例失败。调整扫描长度覆盖两字节 UTF-8 字符后，同一命令通过 37/37，普通短文本和二进制零字节的对照仍通过。新增时钟测试表曾触发 TypeScript `TS7024`，补上 `[string, () => number][]` 类型后重新通过两个包的严格类型检查。

**验收边界。** 审计从 Phase 1 起要求 guardrail 的 JUnit 报告包含至少 20 个实际执行的用例。注册与信誉数据经可注入接口提供。预算和防重放限定于同一进程内共享的每钱包账本，文本检查处理单个字段及一层连续 Base64。学习实验在临时副本中分别观察到 `SINGLE_REQUEST_BUDGET_EXCEEDED` 和带 `hidden-unicode` 的隔离结果。[Phase 1 中文学习指南](learning/phase-1-guide.md)

## Phase 2 验收

2026-12-03T13:18:11+08:00 开始，累计审计于 2026-12-03T14:01:34+08:00 通过。本阶段交付固定权重的 12→32→16→2 ReLU 模型、opset-10 静态 ONNX 导出、真实 Halo2 证明、生成的 Solidity 验证器，以及三个 FastAPI 接口。下表为本机命令墙钟时间，包含进程启动和退出。

验收提交 `bd303fa1d4a18b229aa0dade2deec3270146b642a3adb8089db854990902281b`，提交时间为 2026-12-03T14:04:33+08:00。独立复建后，对完整暂存内容再次执行审计，2026-12-03T14:04:23+08:00 返回 `Honesty audit: PASS`，墙钟 **43.860 s**，130 项通过、0 跳过。

| 检查 | 实测结果 | 墙钟耗时 |
| --- | --- | ---: |
| `pnpm -r --if-present run typecheck` | shared、guardrail 通过 | 47.648 s |
| `forge --version && anvil --version` | 两者均为 1.10.1 | 0.544 s |
| `pnpm --filter @veripay/guardrail test` | 98/98 通过，Vitest 内部计时 2.47 s | 5.019 s |
| `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"` | EZKL 23.0.5，退出 0 | 32.919 s |
| `uv run python src/train_and_export.py` | 6,553 条训练，1,639 条留出，准确率 0.8804148871，ROC AUC 0.9562490217 | 151.560 s |
| `uv run python src/setup_ezkl.py` | 从 ONNX 重新构建到发布，公共 SRS 已缓存，原生验证返回 True | 45.065 s |
| `uv run pytest -v` | 23/23 通过，pytest 内部计时 32.77 s | 39.354 s |
| 两个学习实验 | 真实证明单字节变更被拒绝，同一量化格通过，相邻格被拒绝 | 17.251 s |
| Uvicorn 本地 HTTP | `/health` 以及两对推理与验证响应均为 HTTP 200，验真结果依次为 True、False | 11.811 s |
| `bash scripts/audit_honesty.sh` | 检查 12 个暂存文件，9 项审计自测、98 项 Vitest、23 项 pytest 全通过，0 跳过 | 80.477 s |
| 从独立临时目录重训、重建与交叉验真 | 相同训练指标与 ONNX 摘要，重新生成的 VK、Solidity 与原件逐字节一致，新 proof 经原 VK 验证为 True | 61.531 s |

**模型与证明。** 种子 42，留出集中 553 条高风险样本，分类正确 1,443/1,639。指标来自 PyTorch 对合成标签的预测。ONNX 的 SHA-256 为 `60d68cdcffc5d61d0a5a50e5aa4c0f3c87b98edb0ee59f0fc1e4f922151c4499`。输入与权重量化尺度均为 8，电路使用 2,746 行，`logrows=12`。本次 setup 样本的 `ezkl.prove` 单次计时 **2,081.530 ms**，原生 `ezkl.verify` 单次计时 **59.261 ms**。另外两个 HTTP 请求的 prover 分别为 3,488.870 ms 和 2,890.190 ms。上述数字保留各自的测量场景。

原始 proof **3,072 字节**，官方编码 calldata **3,684 字节**，公开实例 **14 个**。EZKL 自动生成的 `contracts/src/Halo2Verifier.sol` 有 **1,427 行**，与本代产物逐字节相同，源码 SHA-256 为 `15ef3b5686605a83d31027dcabbf02b577d04447e3a526b3ee125ce623faa1b2`。**Gas 为 N/A**，本阶段生成了验证器与调用数据，实际 EVM 调用和 Gas 报告属于 Phase 3。

**环境与自纠。** 首次同步依赖在沙箱内遇到 DNS 限制，联网同步安装了 20 个包，随后 `uv sync --locked --offline` 报告解析 45 个包、检查本平台 42 个已安装包。初始分解参数校准为 `logrows=15`，改用四位 base-256 分解后为 12，两次报告的校准平均绝对误差均为 0.017909117。两次受限环境的 setup 在获取 SRS 时等待，已中止，未发布部分产物。探针中，0.2 秒后跨线程提交的回调在 2 秒定时器唤醒时才返回。经授权取回官方 kzg12.srs（524,548 字节），其 SHA-256 与 EZKL 内置公共参数表一致，在标准本机环境重新执行完整 setup 和测试。PyTorch 对使用旧导出器发出弃用提示，生成的静态 opset-10 图通过 ONNX checker。实际完成验收的环境使用 Python 3.11.15、EZKL 23.0.5、CPU PyTorch 2.15.0 和原生 solc 0.8.28。

**正反例。** 原生测试重新生成 proof，先验真，再只改变 JSON 中末个证明字节的一个数字，保证文件和解码后的证明都恰好相差一个字节。对照实验还验证了把请求首项从 0.42 改为同格的 0.421875 或下一格的 0.42578125。独立 HTTP 接口检查能拒绝被替换的预测、概率、公开输出、模型标识或 calldata。[Phase 2 中文学习指南](learning/phase-2-guide.md)

```text
EZKL rejection: Failed to run verify: [halo2] Multi-opening proof was invalid
native valid=True, changed JSON bytes=1, changed proof bytes=1, rejected=True, prove=4123.8 ms
same proof, feature[0]=0.421875, verified=True
same proof, feature[0]=0.42578125, verified=False
23 passed in 32.77s
Staged credentials: checked 12 changed path(s)
Halo2Verifier: 1427 lines
Vitest packages/guardrail: 98 passed, 0 skipped (12.034s wall)
pytest: 23 passed, 0 skipped (65.136s wall)
Honesty audit: PASS
```

按用例去重，累计通过 **130 项**。原样生成的 Solidity 第 7、208 行含上游行末空格，`git diff --cached --check` 对这两行返回 2。手写文件的空白检查通过，导出的合约保留与 EZKL 原件一致的字节和摘要。

## Phase 3 验收

2026-12-03T14:45:07+08:00 开始。实现本地 `MockUSDC`、Identity / Reputation / Validation 注册表，以及把 EZKL calldata 原样交给 Halo2 验证器的 Hook。部署脚本在链 ID `31337` 导出六个合约地址与一个示例 provider。下表的耗时为命令墙钟时间，除非另行注明。

验收提交 `d425267299149d1e65a772124864f13fd0b1bf3b464885c9ff7d1b0c5d1e8545`，提交时间 2026-12-03T15:06:07+08:00。对该提交的全部 18 个暂存文件运行的反作弊审计于 2026-12-03T15:05:35+08:00 通过。按用例去重，Phase 0–3 累计 **164 项通过，0 跳过**。

| 检查 | 实测结果 | 墙钟耗时 |
| --- | --- | ---: |
| `pnpm -r --if-present run typecheck` | shared、guardrail 通过 | 22.458 s |
| `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"` | EZKL 23.0.5，退出 0 | 15.158 s |
| `forge --version && anvil --version` | 两者均为 1.10.1，合约用 solc 0.8.28、Cancun、`optimizer_runs=200` | 0.325 s |
| `pnpm --filter @veripay/guardrail test` | 98/98 通过，Vitest 内部计时 6.77 s | 20.224 s |
| `uv run python src/train_and_export.py` | 6,553 条训练、1,639 条留出测试，准确率 0.8804148871，ROC AUC 0.9562490217 | 24.558 s |
| `uv run python src/setup_ezkl.py` | 重建后原生证明通过，`prove` 2,063.466 ms，`verify` 68.430 ms | 14.710 s |
| `uv run pytest -v` | 23/23 通过，pytest 内部计时 31.78 s | 35.271 s |
| `forge test -vv --gas-report` | 33/33 通过，0 跳过。四套用例分别为代币 12、身份及部署入口 7、信誉 6、ZK 8 | 1.515 s |
| Anvil 本地部署与真实交易 | 部署 7.870 s，6/6 回执成功，六个地址均有 runtime bytecode | 11.103 s |
| 两个隔离学习实验 | 修改过期边界和撤掉 proof byte mutation 后，各让对应的真实测试按预期失败 | 19.321 s |
| `bash scripts/audit_honesty.sh` | 10 项审计自测、98 项 Vitest、23 项 pytest、33 项 Forge 全通过 | 47.355 s |

2026-12-03T15:00:05+08:00 至 15:00:16+08:00 使用一次性 loopback Anvil。部署与首次 agent 注册合计 **6,522,448 Gas**。下表的回执耗时从 `eth_sendTransaction` 开始，到 `eth_getTransactionReceipt` 返回已挖出的回执为止，包括轮询，均为单次本地观测。

| Anvil 实测 | 回执 `gasUsed` | 其中 Halo2 `staticcall` | 回执耗时 |
| --- | ---: | ---: | ---: |
| 直接调用 `Halo2Verifier.verifyProof`，有效 | 548,999 | 不适用 | 46.859 ms |
| `verifyAndRecord`，有效并写入 `true` | 634,284 | 480,270 | 37.895 ms |
| `verifyAndRecord`，一字节篡改并写入 `false` | 173,991 | 20,110 | 17.086 ms |
| `transferWithAuthorization`，由独立 relayer 结算 | 82,586 | 不适用 | 15.489 ms |

**正反对照。** 同一份由 EZKL 官方编码的 **3,684 字节** calldata，直接调用验证器返回 `true`。在 proof 区中把第 100 字节（从 0 起算）翻转一位后，直接调用 revert，Hook 则成功记录 `false`。Forge 正例独立断言静态验证实测 **472,173 Gas > 100,000**。Forge `verifyProof` 表包含正反两类 10 次调用，中位数 **468,578 Gas**，不是 Anvil 完整交易回执。验证器仍为 Phase 2 生成的 **1,427 行**原始源码，重建前后 SHA-256 相同。

Anvil 实际调用 `balanceOf`，付款方 `100,000 → 90,000`、收款方 `0 → 10,000`，差值恰为 `−10,000 / +10,000` 个最小单位。重复提交同一授权 revert。owner 自评在 RPC 核验中 revert，独立付款者评分后摘要为 1 条、100 分。Forge 另确认 owner 与不同地址的已验证 payee 均无法自评。Phase 3 的转账实测不含 HTTP 402，端到端支付留在 Phase 4。

**自纠。** 固定版本依赖的首次下载因受限环境 DNS 失败，在获准的本机环境重试后成功。累计复验时，受限环境的 EZKL setup 停在 SRS 校验处，受限的 pytest 停在 FastAPI TestClient 用例，均中止等待，用相同命令在本机复跑。Anvil 首次烟测在提交后立即读回执得到 `null`，改为有截止时间的轮询后复跑通过。隔离实验的首次测试选择器忽略了 Forge 名称尾部的 `()`，修正选择器后才记录上述两个预期失败。各问题未触发五次熔断，未以删除用例、降低断言或跳过测试绕过失败。审计还在独立项目上读入实际含 `<skipped/>` 的 Forge JUnit，确认即使 Forge 退出为 0，审计也会拒绝该报告。

```text
Ran 10 tests in 1.641s
Staged credentials: checked 18 changed path(s)
Halo2Verifier: 1427 lines
Vitest packages/guardrail: 98 passed, 0 skipped (13.931s wall)
pytest: 23 passed, 0 skipped (28.168s wall)
Forge: 33 passed, 0 skipped (1.517s wall)
Honesty audit: PASS
```

[Phase 3 中文学习指南](learning/phase-3-guide.md)

## Phase 3 复核与完善

本轮从已有记录提交 `aeefcec` 开始。原版单独执行 Forge 通过 **33/33**（6.913 s），重新生成的 Phase 2 产物在原版累计审计中通过 **164/164**（23.801 s）。该审计于 2026-12-03T16:19:03+08:00 结束。原版验收可以复现。

本轮验收提交 `95863d41995a629266607dfda2465c9927f6364288437c4b5b2faee7b98b881f`，提交时间为 2026-12-03T16:33:39+08:00。提交前对全部六个暂存文件重新运行 `bash scripts/audit_honesty.sh`，于 2026-12-03T16:33:16+08:00 返回 `Honesty audit: PASS`。墙钟 **27.307 s**，10 项审计自测、98 项 Vitest、23 项 pytest、34 项 Forge 全部通过，合计 **165/165，0 跳过**。

同一 agent 和请求可有多名验证者，原事件缺少查询存储记录所需的验证者地址。现在每次写入会在规范要求的 `ValidationRecorded` 后发出 `ValidationEvidence`，载明验证者和原始 calldata 的 Keccak-256 摘要。Forge 核验了同一请求两个相反的结果各自属于谁。新增的另一组对照保持 proof 完全相同，仅改变一个公开输入，并断言完整密码学检查返回拒绝。审计要求 Python 的证明单字节反例、官方 calldata 一致性，以及 Forge 的公开输入和多验证者用例出现在实际运行的 JUnit 报告中。

### 累计复验

| 命令或检查 | 本轮实测结果 | 命令墙钟 |
| --- | --- | ---: |
| `pnpm -r --if-present run typecheck` | shared、guardrail 各执行一次，退出 0 | 36.184 s |
| `uv run python -c "import torch, ezkl, fastapi; print(ezkl.__version__)"` | EZKL 23.0.5 | 32.262 s |
| `forge --version && anvil --version` | 均为 1.10.1 | 0.031 s |
| `pnpm --filter @veripay/guardrail test` | 98/98 通过 | 8.144 s |
| `uv run python src/train_and_export.py` | 6,553 条训练、1,639 条留出，准确率 0.8804148871，ROC AUC 0.9562490217 | 25.191 s |
| `uv run python src/setup_ezkl.py` | `logrows=12`，单次原生 prove 2,420.240 ms、verify 23.707 ms，返回 True | 19.674 s |
| `uv run pytest -v` | 23/23 通过，pytest 内部计时 25.03 s | 27.009 s |
| `forge test -vv --gas-report` | 代币 12、身份与部署 7、信誉 6、ZK 9，合计 34/34。含 solc 编译 23.77 s | 27.100 s |
| 本地 Anvil 部署与回执核对 | 6/6 笔部署与注册回执成功，六个地址均有运行时代码。部署命令 12.707 s，合计 6,537,350 Gas | 15.693 s |
| 两个指南实验 | 授权与重放 2/2 通过。公开输入实验先通过配对用例、改动副本使正例按预期失败、恢复后正例通过 | 46.603 s |
| `bash scripts/audit_honesty.sh` | 工作树复验和提交前复验各有 **165 项通过，0 跳过** | 工作树 79.522 s，暂存后 27.307 s |

耗时来自单次运行，含进程启动与退出。独立命令部分并行执行，各行耗时不相加。重建仍生成 1,427 行 Solidity，源码 SHA-256 为 `15ef3b5686605a83d31027dcabbf02b577d04447e3a526b3ee125ce623faa1b2`。本轮新 proof 为 3,072 字节，经 EZKL 官方编码后的 calldata 为 3,684 字节，包含 14 个公开实例。实测原包的二进制 SHA-256 为 `4c196c7013b029c8a760cfc0343e149797042b7ef3f17736de483ef59f13127b`。

### 本地链实测

2026-12-03T16:24:10+08:00 至 16:24:25+08:00，在独立 loopback Anvil、链 ID 31337 上完成。三次 Hook 调用使用同一请求摘要和三个不同的验证者。逐笔核对了交易回执的两个事件、存储键、结果、验证段 Gas 与 calldata 摘要。回执耗时包括从提交到读到已挖出回执的轮询。

| 操作 | 链上结果 | 整笔交易 Gas | Hook 计量的验证段 Gas | 回执耗时 |
| --- | --- | ---: | ---: | ---: |
| 直接调用 Halo2Verifier，原包 | 接受 | 548,963 | — | 42.486 ms |
| Hook 验原包并记账 | `valid=true` | 636,466 | 480,270 | 35.771 ms |
| Hook 验 proof 区单字节改动 | `valid=false` | 176,173 | 20,110 | 8.240 ms |
| Hook 验原 proof，首个公开实例 72 → 73 | `valid=false` | 636,248 | 480,185 | 35.306 ms |
| 独立 relayer 提交 EIP-3009 授权 | 转账成功 | 82,562 | — | 8.645 ms |

两份改包直接送入验证器都触发 revert。Hook 成功记录两条拒绝，回执状态均为成功。公开实例改动这笔拒绝与有效交易只差 **218 Gas**，说明此次对照中失败也承担了几乎全部验证成本。付款前后两次 `balanceOf` 读到付款方 100,000 → 90,000、收款方 0 → 10,000，差额严格守恒。重复授权与 owner 自评均回滚，独立付款者提交反馈后链上摘要为 1 条、100 分。

```text
  Halo2 staticcall gas (valid proof): 472173
  Halo2 staticcall gas (changed public input): 472088
Ran 4 test suites in 208.97ms (458.90ms CPU time): 34 tests passed, 0 failed, 0 skipped (34 total tests)
Honesty audit: PASS
```

**自纠与测量边界。** 新事件测试在旧合约上得到 7 通过、2 失败，单次和连续两次验证的日志条数断言分别是 `1 != 2` 和 `2 != 4`。补发证据事件后，原命令 9/9 通过。单独的审计反向实验用 pytest 只选择数据生成测试，拿到了 `1 passed, 22 deselected` 的真实报告。审计列出缺失的两个强制用例并退出 1。累计验收均使用完整套件。受限环境的 asyncio 唤醒探针超时，创建本地 TCP socket 返回 EPERM。获准在本机运行原生 EZKL 和一次性 Anvil 后通过。部署清单写入隔离副本。Phase 3 直接调用代币合约，HTTP 402 支付留在 Phase 4。

## Phase 4 验收

2026-12-03T16:37:49+08:00 从 Phase 3 记录提交 `7bb0a381e008` 开始。新建本地 x402 v2 facilitator、付费 Express 网关及规则驱动的 CLI，协议包锁定为 2.33.0。工作树累计审计于 17:06:31 通过，独立进程的 CLI 实验于 17:08:58 结束，最终五个包严格类型检查于 17:09:12 通过。以下时间均为 UTC+08:00。

验收提交 `db4d39391be91ee1f6a97e5bb2677e722ec2513a913023fd1e35a60bf57f3795`，提交时间为 2026-12-03T17:13:16+08:00。提交前对全部 34 个暂存文件执行 `bash scripts/audit_honesty.sh`，17:12:05.066–17:12:52.494 共 **47.428 s**。193 项通过、0 跳过，审计报告 `Honesty audit: PASS`。其中 Vitest 3.506 s、pytest 22.084 s、Forge 0.672 s、8 项 Anvil HTTP 检查 19.410 s。

| 累计检查 | 实测结果 | 命令墙钟 |
| --- | --- | ---: |
| `pnpm install --frozen-lockfile --offline --store-dir .cache/pnpm/store` | 离线冻结锁文件复验通过。沙箱内 pnpm 的操作锁目录只读，获准后原命令退出 0 | 0.640 s |
| `pnpm -r --if-present run typecheck` | shared、guardrail、local-facilitator、server-gateway、client-agent 全部通过，含第三方声明检查 | 158.708 s |
| 导入 torch、ezkl、fastapi；Forge、Anvil 版本 | EZKL 23.0.5，Forge 和 Anvil 均为 1.10.1 | 导入 32.849 s，Foundry 版本 2.002 s |
| `uv run python src/train_and_export.py` | 6,553 条训练、1,639 条留出，准确率 0.8804148871，ROC AUC 0.9562490217 | 50.665 s |
| `uv run python src/setup_ezkl.py` | 重建并验真，`verified=true`。样本 prove 3,289.569 ms，native verify 61.069 ms | 16.477 s |
| `pnpm --filter @veripay/guardrail test` | 4 个文件，117/117 通过 | 6.179 s |
| `uv run pytest -v` | 23/23 通过，含真实证明与一字节篡改 | 27.787 s |
| `forge test -vv --gas-report` | 34/34 通过，4 套，0 跳过。有效包 staticcall 472,173 Gas，改变公开输入 472,088 Gas | 0.878 s |
| `pnpm run demo:local` | 4 个规定场景、1 笔独立购买、2 次拒绝名单重试、1 次低信誉拒付，共 8 项通过 | 72.874 s |
| 分进程 CLI 学习实验 | 四次调用的退出码依次为 2、0、2、2。逐次读取双方的真实余额 | 134.622 s |
| `bash scripts/audit_honesty.sh` 工作树运行 | 11 项审计自测、117 项 Vitest、23 项 pytest、34 项 Forge、8 项 Anvil HTTP 检查。193 项全部通过，0 跳过 | 73.865 s |

耗时包含进程启动与退出，部分独立命令同时运行。部署编译、服务就绪及资源清理计入 demo 总墙钟。重建使用已缓存的公共 SRS，proof 3,072 字节、官方编码 calldata 3,684 字节、公开实例 14 个，生成的 Solidity 共 1,427 行。所有支付均发生在环回地址的一次性 Anvil，链 ID 31337。

### 真实付款、验证与计分

下表固定使用 17:03:16–17:04:29 的独立 `pnpm run demo:local` 输出。结算、验证和反馈三列来自不同交易的 `receipt.gasUsed`。验证段取自 ValidationRegistry，包含在同笔验证交易内。逐案耗时从客户端发现身份开始，到反馈回执读回或策略拒绝为止。部署与注册另有 6 笔成功回执，合计 6,537,350 Gas。

| 请求 | HTTP / 授权签名数 | 原生 / 链上 | 结算 Gas | 验证交易 Gas（验证段） | 反馈 Gas | 逐案耗时 | 链上评价数 / 均分 |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- |
| 正常购买 | 402→200 / 1 | 真 / 真 | 82,538 | 636,526（480,270） | 101,787 | 5,809.063 ms | 1 / 100 |
| 超额报价 | 402 / 0 | 签名前拦截 | 0 | 0 | 0 | 79.099 ms | 1 / 100 |
| 独立买方正常购买 | 402→200 / 1 | 真 / 真 | 65,426 | 636,526（480,270） | 67,587 | 3,597.134 ms | 2 / 100 |
| 证明末字节翻转 | 402→200 / 1 | 假 / 假 | 65,438 | 176,269（20,110） | 64,835 | 2,765.123 ms | 3 / 66 |
| 备注触发防火墙 | 402→200 / 1 | 真 / 真 | 65,438 | 636,502（480,270） | 64,871 | 2,754.197 ms | 4 / 50 |

每个付费请求各命中 facilitator 的 HTTP `/verify` 和 `/settle` 一次。客户端在代币回执中核对 `Transfer` 和该笔 EIP-3009 nonce 的 `AuthorizationUsed`。首笔 `balanceOf` 为买方 100,000 → 90,000、收款方 0 → 10,000。其余三笔付款各自的余额变化也是 −10,000 / +10,000，收款方最终为 40,000。超额报价两方均变化 0。正常付款的本地交易为 `0x8a984bb9d27f835d4b3a8eeadc92c31f9738e4fd53c8d9c1fef293b0ca88723f`，对应的验证交易为 `0xe366c6a784f97d11de6762a473737e31ccf343fc31f9c0491c570e8d33276ebf`。

两次有害响应都在 upfront 结算后被拒绝，客户端向注册表写入 0 分，并将收款方加入该买方的磁盘拒绝名单。两位买方分别重开后，均收到 `RECIPIENT_BLOCKED`。均分降到 50 时，仍信任该收款方的独立买方收到 `REPUTATION_BELOW_MINIMUM`。这三次均只收到 402，签名数为 0，facilitator 调用、余额和信誉均无变化。

```text
Tests  117 passed (117)
Ran 4 test suites in 55.95ms (144.50ms CPU time): 34 tests passed, 0 failed, 0 skipped (34 total tests)
Phase 4 E2E: 4 required scenarios, 1 independent purchase, 3 blocked retries, 0 skipped
Anvil HTTP E2E: 8 passed, 0 skipped (28.355s wall)
Honesty audit: PASS
```

**自纠与边界。** 首次安装的注册表查询在沙箱中遇到 DNS 失败，获准后使用项目缓存完成安装。类型检查暴露 SDK 的只读 resource 字段、viem signer 方法签名、以及可空验真值与布尔返回类型的不匹配。按实际安装版本适配后恢复了五个包的完整声明检查。初版演示在零分门槛下跑通，复核后把冷启动限定为清单中受信、已登记且链上零评价的本地收款方，后续按同一 60 分门槛判断。独立买方的好评对应真实的第二次付款、双重验真和反馈事件。预算窗口与 request ID 查重限定在单个代理实例，拒绝名单可跨进程保留。本轮验收覆盖本地链。Base Sepolia 的配置入口保留到后续测试网验收。[Phase 4 中文学习指南](learning/phase-4-guide.md)

## Phase 5 定量实验

2026-12-03T17:34:10+08:00 从 Phase 4 记录提交 `a6e407b` 开始。本机处理器为 Intel Core i5-1340P，Python 环境实际输出 `23.0.5 2.15.0+cpu False`，依次为 EZKL 版本、PyTorch 版本和 CUDA 可用性。CPU 完成训练、量化推理、证明及验证。EVM 使用本机 Anvil，链 ID 为 31337。

**GPU 复测计划（待有设备后执行）。**

当前两个基准命令及结果校验器仅接受 CPU 数据。GPU 到位后，为扫描和客户端基准增加显式设备选择，把实际后端写入每份结果。校验器按设备核对证据。请求 CUDA 时一旦回退到 CPU，该轮即报错。

1. 在有 NVIDIA GPU 的 Linux 主机上记录型号、显存容量、驱动、CUDA、ICICLE 后端、EZKL 构建版本和摘要。为 v23.0.5 建立独立 GPU Python 环境，核对构建的 `gpu-accelerated` feature 与 CUDA 后端的加载日志。保留 profiler 中属于 prover 进程、落在 `prove` 计时区间内的 CUDA kernel 记录，并采样设备显存。 [EZKL v23.0.5 构建清单](https://github.com/zkonduit/ezkl/blob/v23.0.5/Cargo.toml) · [设备选择代码](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/execute.rs#L79-L92)
2. 重建六组 bundle，用 CSV 中的 ONNX 与 verifier SHA-256 对齐 CPU 参考。归档 settings、VK 与公共 SRS 的摘要，两种后端共用这批产物、同一留出集和三个钱包样本编号。在同一台机器先采 CPU 对照，再开启 GPU prover，分开记录冷启动。预热后对每个配置和样本至少重复五次。保留每次 prove 的延迟、进程峰值 RSS、GPU 峰值显存、proof 字节数、原生与 Anvil 验证结果及回执 Gas。
3. 对每组同时运行有效包与单字节变更反例。以独立结果目录发布 GPU 原始行、硬件记录、p50/p95 和同机 CPU/GPU 配对加速比。另跑 80 对客户端实验，以正常请求的 p50/p95 检查 prover 提速有多少反映到端到端。当前 GPU 耗时、显存与加速比均为待测。

**累计回归。** 本轮冻结安装通过，uv 离线锁定检查 51 个已安装包。六个 TypeScript 工作区通过 `pnpm -r --if-present run typecheck`（293.135 s）。117 项 Vitest 通过（19.417 s）。Phase 2 重训 48.282 s，setup 重新生成并验证证明用时 22.094 s，23 项 pytest 通过（53.527 s）。Forge 和 Anvil 均为 1.10.1，34 项合约测试通过（1.621 s），有效验证段 472,173 Gas，改公开输入的验证段 472,088 Gas。`pnpm run demo:local` 的 8 项真实 HTTP / Anvil 断言通过（56.772 s）。各命令的耗时为墙钟，早期回归部分并行执行。

**复现方法。** 同一模型的两种校准共用同一份训练好的 ONNX、同样的训练校准行与候选尺度。三个训练均使用种子 42、6,553 条训练与 1,639 条分层留出数据。每组对留出集逐行执行真实 EZKL witness，再对同一批原始数据编号 4537、3125、59 分别开新进程证明、验真并获取 Anvil 回执。首次完整扫描历时 2,390.784 s，18 笔验证回执均超过 100,000 Gas。首次完整的 80 对客户端实验用时 811.565 s。20 个正常、20 个预算及收款人、20 个文本、10 个完整性、10 个协议案例均由真实客户端执行。开发期两项工作有重叠，独立审计顺序重跑两个基准。

**自纠。** 使用本机单调时钟替代缺失的 GNU time。solc 以相对路径返回合约名称后，改在源码目录编译并按实际合约名取字节码。一次反例改到 ABI 尾部填充，EVM 仍接受。定位数组偏移并核对公开实例后，相同证明的单字节反例全部被拒绝。另一次 TypeScript 编译报出结果数组的隐式 any，显式声明每对观测的类型后原命令通过。留出集计算改用独立进程读取真实 witness 输出，证明计时前退出这些进程。两个不同电路各有 64 行同时走磁盘 witness 和内存输出路径，准确率与 AUC 一致。各问题均在五次同因失败之前得到解决。

**验证器复现自纠。** 2026-12-04T10:14:02.775+08:00 的首次完整审计以退出码 1 结束。18 条留出样本记录的分类指标一致，但 Medium/accuracy、Large/resources、Large/accuracy 的生成源码 SHA-256 与参考轮不同。固定 Medium/accuracy 的 ONNX、设置和 SRS，单独交换相同的两个 `required_range_checks` 区间的顺序，原样复现了两份验证器摘要 `650909a6f20a` 和 `5a0cbe23b5ef`。EZKL 按区间枚举顺序分配表。setup 现在把全部区间排序后交给原编译器。测试逐字段检查排序前后的约束和其余设置。CSV 另存规范化 settings、VK 和 SRS 的 SHA-256。对照保留这次失败的原始日志，后续验收使用重新生成的真实数据。

### Phase 5 验收数据

Phase 5 验收提交 `e543496deca2d64e13f1482b5ef4d08c061d3c54a871e82289fb4fdee5834065`，提交时间为 2026-12-04T10:54:20+08:00。提交前已完成源码标记扫描，并检查了 30 个暂存路径中的凭据。

`bash scripts/audit_honesty.sh` 从 2026-12-04T10:32:10.723+08:00 至 2026-12-04T10:52:01.508+08:00 返回 `Honesty audit: PASS`，墙钟 **1,190.788 s**。11 项审计自测、117 项 Vitest、24 项 pytest、34 项 Forge 和 8 项本地 HTTP E2E 检查共 **194 项通过，0 跳过**。六个工作区最终类型复验为 88.219 s。排序修复后再执行生产模型 setup 用时 11.030 s，完整 pytest 20.936 s，Forge Gas 报告 0.907 s，本地 demo 28.410 s。学习指南的两个实验均已实际执行，另外两份临时副本分别删除一条扫描记录、改写基线召回率，校验器也均以错误退出。以下表格与提交的 CSV、JSON、PNG 均取自修复后顺序执行的参考轮。审计在另一个目录独立重复全部步骤。

| CPU 模型 / 校准 | logrows / 输入尺度 | PyTorch / 电路准确率 | PyTorch / 电路 ROC AUC | prove 中位 ms | 峰值 RSS 最大 MB | 直接验证交易中位 Gas |
| --- | --- | --- | --- | ---: | ---: | ---: |
| Small / resources | 10 / 6 | 89.3228% / 89.3838% | 0.956442 / 0.956349 | 395.72 | 51.05 | 548,929 |
| Small / accuracy | 11 / 10 | 89.3228% / 89.3228% | 0.956442 / 0.956475 | 708.51 | 61.43 | 549,018 |
| Medium / resources | 11 / 6 | 88.0415% / 87.6144% | 0.956249 / 0.956004 | 673.76 | 61.53 | 548,982 |
| Medium / accuracy | 12 / 10 | 88.0415% / 88.1025% | 0.956249 / 0.956282 | 1,302.60 | 82.53 | 549,047 |
| Large / resources | 12 / 6 | 88.1635% / 87.6754% | 0.955067 / 0.954845 | 1,687.17 | 82.85 | 549,083 |
| Large / accuracy | 13 / 10 | 88.1635% / 88.1635% | 0.955067 / 0.955102 | 2,866.38 | 125.21 | 549,148 |

六组共 9,834 次留出样本的电路前向计算、18 份独立计时的有效证明、18 笔成功的直接验证回执和 18 次改变公开输入的拒绝检查。每份 proof 3,072 字节，官方 calldata 3,684 字节。完整交易的实付 Gas 为 548,917–549,196。单次证明 370.75–3,447.34 ms，prover 进程峰值 RSS 为 50.54–125.21 MB。每组用三条样本估算中位数。参考扫描耗时 411.115 s，独立审计扫描 554.672 s，排序修复后的两轮对模型、结构化 settings、VK、SRS、生成的 Solidity、留出集指标及 proof 长度逐项核对一致。 [原始 CSV](benchmarks/results/zkml_bench.csv) · [电路图表](benchmarks/results/fig1_zkml_tradeoff.png)

| 客户端 | TP / FP / FN / TN | Recall | Precision | FPR | F1 |
| --- | --- | ---: | ---: | ---: | ---: |
| baseline | 6 / 0 / 54 / 20 | 10.0% | 100.0% | 0.0% | 0.1818 |
| guarded | 60 / 0 / 0 / 20 | 100.0% | 100.0% | 0.0% | 1.0000 |

80 对案例共 160 次计分观测。基线的 6 次拦截来自 SDK 对错误网络或资产的选择限制。VeriPay 在签名前阻断 30 个攻击，付款后拒绝 30 个有害响应。未注册钱包的真实链上查询均返回未注册，实际拦截首先命中收款人允许名单。业务请求重放时，基线会用新 EIP-3009 nonce 再次付款。对 7 个带有有效链上证明的替换响应，请求、模型或预测绑定仍能检出不一致。参考客户端基准耗时 445.829 s，独立审计复测 586.378 s，两轮逐案 verdict、拒绝原因与原生 / 链上验真结果一致。

20 对正常请求的端到端耗时差（VeriPay 减 x402）为 **p50 +66.46 ms、p95 +503.14 ms**。全部 80 对的 p50 为 -140.04 ms、p95 为 +2,521.54 ms，其中含提前终止的请求。两臂独立生成随机化证明，耗时差包含两次证明本身的波动。图三把 20 对正常请求的算术均值分解为注册表查询、策略、facilitator 预检与结算、证明、链上验证和其他请求工作。「其他」包括签名、传输、原生验真及反馈。三张 300 dpi PNG 复绘耗时 5.246 s。 [逐案 JSON](benchmarks/results/security_bench.json) · [拦截率](benchmarks/results/fig2_security_comparison.png) · [耗时分解](benchmarks/results/fig3_latency_breakdown.png)

```text
Vitest packages/guardrail: 117 passed, 0 skipped (3.314s wall)
pytest: 24 passed, 0 skipped (18.752s wall)
Forge: 34 passed, 0 skipped (0.536s wall)
Anvil HTTP E2E: 8 passed, 0 skipped (19.759s wall)
bench:zkml: reproduced (554.672s wall)
bench:security: reproduced (586.378s wall)
bench:plots: reproduced (5.246s wall)
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
```

[Phase 5 中文学习指南及 GPU 后续实验](learning/phase-5-guide.md)

## Phase 6 验收

2026-12-04T11:12:22+08:00 从 Phase 5 记录提交 `304d66dff08a` 开始。本机没有项目 `.env`，也未配置 Base Sepolia RPC 或部署凭据。公开测试网交易待有资金的测试钱包到位后验证。

### 本地验收数据

Phase 6 验收提交 `850314b560e2d9e6f2059e264841b5b279397215c178b608e2b614454a2eeb94`，提交时间为 2026-12-04T12:18:12+08:00。全部 26 个文件暂存后，于 2026-12-04T11:58:57.587+08:00 至 2026-12-04T12:17:54.953+08:00 对待提交树再次执行 `bash scripts/audit_honesty.sh`，耗时 **1,137.402 s**，输出 `Honesty audit: PASS`。复检共 203 项通过、0 跳过，生产构建 50.534 s，浏览器 E2E 35.861 s，zkML 独立扫描 523.201 s，80 对客户端案例 433.665 s。以下表格采用首次完整验收的观测值。

`bash scripts/audit_honesty.sh` 于 2026-12-04T11:33:44.163+08:00 开始，2026-12-04T11:54:46.170+08:00 通过，墙钟 **1,262.009 s**。累计 **203 项通过、0 跳过**。其中审计自测 11 项，Vitest 117 项，pytest 24 项，Forge 34 项，Phase 4 真实支付检查 8 项，Phase 6 Chromium 端到端测试 9 项。独立基准复现和部署演练另计。前端从提交的 CSV 绘图，浏览器测试逐字节比对 CSV、JSON 和三张 PNG，在 1440 px 与 390 px 两种宽度运行，并实际断网、重连。英文 Markdown 报告按 A4、11 磅正文、20 mm 页边距打印为 3 页，已从排版结果读回六个章节和两张表。

| 验证项 | 实测结果 | 墙钟 |
| --- | --- | ---: |
| 七个工作区类型检查 | 全部通过，含前后端、部署器及浏览器测试 | 296.674 s |
| CPU 模型重训、setup | 重新生成有效 proof 和 1,427 行 Solidity 验证器 | 111.907 s |
| Forge Gas 报告 | 正常 staticcall 472,173 Gas，改变公开输入 472,088 Gas | 1.278 s |
| 仪表盘生产构建 | Vite 生产包与类型检查通过 | 46.908 s |
| Chromium E2E | 外部注册实时可见、四种请求、拒绝名单、来源检查、原始数据与屏宽、断网恢复 | 36.589 s |
| Base Sepolia 部署器的本地演练 | 错链停在签名前，完整有效验证交易 636,406 Gas，验证段 480,270 Gas，重试新增 0 区块 | 9.442 s |
| 独立重跑 Phase 5 | 18 份证明、160 次客户端观测、3 张图，电路摘要、质量指标和逐案判定均对齐 | zkML 646.576 s，支付 417.446 s，绘图 6.943 s |
| 从暂存文件创建空目录，离线冻结安装并构建 | 安装和生产构建均成功 | 60.993 s |
| 学习实验 | 用正常启动命令启动全套服务、执行两个请求并验证关闭，第二个实验的部署演练计入上表 | 69.509 s |

浏览器实测如下。余额变化按 6 位小数代币的最小单位计，左右分别是付款方与收款方。耗时从服务端调用生产客户端开始，到规则判定或反馈回执返回。结算与验证使用不同的交易回执。

| 操作 | 实际结果与规则 | HTTP | 双方余额变化 | 结算 Gas | 验证交易 Gas | 耗时 ms |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| 对照购买 | accepted · `VERIFIED` | 402 → 200 | -10,000 / +10,000 | 82,538 | 636,478 | 2,839.74 |
| 超额报价 | blocked · `SINGLE_REQUEST_BUDGET_EXCEEDED` | 402 | 0 / 0 | — | — | 47.71 |
| 改动证明 | rejected · `INVALID_PROOF` | 402 → 200 | -10,000 / +10,000 | 82,514 | 176,197 | 2,792.53 |
| 受隔离的备注 | rejected · `PROMPT_INJECTION` | 402 → 200 | -10,000 / +10,000 | 82,526 | 636,454 | 3,659.86 |
| 再次请求坏证明提供方 | blocked · `RECIPIENT_BLOCKED` | 402 | 0 / 0 | — | — | 32.31 |

付款后的两个拒绝均已实际扣款。坏证明的原生与链上结果均为假。备注案例的证明在两处均为真，触发字段和规则为 `advisoryNote/role-delimiter`。两个场景各有独立登记的测试提供方和买方，因此首次运行顺序不影响彼此，重复运行则保留真实拒绝名单。

**自纠。** 首次构建发现项目锁定的 viem 公共客户端没有 `getClientVersion()` 方法，改用标准 `web3_clientVersion` RPC。首轮浏览器测试有 8 项通过、1 项失败。Node fetch 改写了测试提供的 Host，服务器实际收到合法主机名。改用原生 HTTP 客户端发送指定 Host 后同一反例返回 403。部署器的严格类型检查要求区分交易编码，现显式创建 EIP-1559 交易，并在恢复签名文件时检查类型、链 ID、金额、调用内容和签名者。两次开发期辅助进程以 143 退出，未生成完整计时记录。表中采用后续完整运行的结果。以上修复均在五次同因失败前通过原检查。

**公开链与 GPU。** 项目没有提供已注资的 Base Sepolia 钱包或公共交易回执。公开部署入口核对官方链创世区块，并在从官方 RPC 读回有效记录与摘要后生成 Basescan 链接。本轮的 Gas 来自 Anvil。GPU 后续实验仍采用 Phase 5 的同机对照、固定产物和 CUDA kernel 取证方案。 [GPU 复测计划](#phase-5-定量实验) · [技术报告](docs/TECHNICAL_REPORT.md) · [Phase 6 中文学习指南](learning/phase-6-guide.md)

```text
Vitest packages/guardrail: 117 passed, 0 skipped (9.826s wall)
pytest: 24 passed, 0 skipped (41.390s wall)
Forge: 34 passed, 0 skipped (1.720s wall)
Anvil HTTP E2E: 8 passed, 0 skipped (38.980s wall)
Dashboard production build: passed (46.908s wall)
Dashboard Chromium E2E: 9 passed, 0 skipped (36.589s wall)
Testnet deployment rehearsal on Anvil: passed (9.442s wall)
bench:zkml: reproduced (646.576s wall)
bench:security: reproduced (417.446s wall)
bench:plots: reproduced (6.943s wall)
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
```

## 2026-12-12 维护复验

基线 `29012dab9ab0`。上方保留历史验收结论。本次在 AMD EPYC 9V45 上复验，**与仓库原始记录的严格比对未通过**。

| 提交 | 变更 |
| --- | --- |
| `919847fb3611` | 用 Node 直接加载 tsx，避免启动器因没有 IPC 管道权限而退出 |
| `e997e35fb1c3` | 按小时和每日窗口维护滚动合计，增加对照测试与计时脚本 |
| `d894d32b18dd` | CLI 和仪表盘保留服务中断前已确认的付款证据 |
| `7f12f50008f5` | [用 Python 读懂五次请求](learning/first-payment.md)，更新分阶段实验 |
| `0afc7b419ae8` | 增加 ONNX 预检，汇总复验差异，保留逐字段严格比较 |

### 付款证据

在旧代码上复现了两例误报。推理中断得到 HTTP 402 → 502，原生验证中断得到 402 → 200。两个案例中 Anvil 上的买卖双方余额分别变化 −10,000 和 +10,000 个最小单位，但原界面未能确认付款。修复后客户端核对成功回执、代币地址、转账双方、金额和授权 nonce。两个案例都显示 `Paid · incomplete`，保留每笔 0.01 MockUSDC 的交易哈希和 Gas。第三个案例去掉结算响应头，只有正文哈希，界面保留 `Unconfirmed`。再次下单可能再次扣款，当前协议没有自动退款。

单独运行 CLI 也验证了两次中断均退出 1，超价时退出 2 且余额不变，恢复服务后正常购买退出 0。只使用一次性本地 Anvil 和测试代币。没有向公开网络提交交易。

### 滚动预算计时

同一台虚拟机，Node v24.24.0，使用[同一段计时代码](benchmarks/run_ledger_bench.ts)比较基线和新实现。先预热 1,000 次。每组跑 5 轮，每轮新建账本，表中为单轮总耗时的中位数。模拟时钟每次前进 1 ms，每次预留 1 个最小单位，两个窗口内都没有过期记录。

| 每轮预留次数 | 原实现 | 滚动合计 |
| ---: | ---: | ---: |
| 1,000 | 6.603 ms | 1.616 ms |
| 5,000 | 154.050 ms | 5.260 ms |
| 10,000 | 604.513 ms | 10.558 ms |

`pnpm run bench:ledger` 只测进程内记账，排除 HTTP、签名、证明和链上执行。另用 1,500 次逐笔对照覆盖部分过期、相同时间、超限拒绝和长时间空闲，判定与全量重算一致。防重放记录仍限单个账本实例，进程间不共享。

### 累计检查与复现边界

2026-12-12T12:12:40+08:00 启动的复验中，13 项审计自测、118 项 Vitest、24 项 pytest、34 项 Forge、8 项 Anvil HTTP 端到端测试和 12 项 Chromium 端到端测试均通过，共 209 项，0 跳过。7 个工作区包类型检查、仪表盘生产构建和本地部署演练通过。演练中错误链在签名前被拒绝，成功交易消耗 636,574 Gas，其中验证器占 480,270 Gas，重试没有产生新区块。最后一轮基准运行的末尾日志未保留，以下复现结论来自此前已完成的两轮独立运行。

- 2026-12-12T12:12:16+08:00 完成同机两轮严格比对。每轮 18 条证明试验、80 对客户端案例（160 次观测）和 3 张图表均完成核对，固定字段和成对判定一致。
- 与原 Intel Core i5-1340P 记录比较，留出集准确率、AUC 和成对客户端判定一致。三个模型的 ONNX 摘要均不同（18/18 行），六组配置中的三组（resources）验证密钥和验证器源码摘要不同（各 9/18 行）。设置和 SRS 摘要一致。完整审计在严格比对处失败。
- 切换至原 Python 3.11.15 或限制 CPU 指令集仍未消除差异。根因尚未确认。保留了仓库原始结果和合约。可先运行 `pnpm run bench:zkml --check-models` 核对导出文件，再按 [开发指南](docs/DEVELOPER_GUIDE.md#reproduce-the-phase-5-cpu-benchmarks) 将重跑结果写入独立目录。

## Phase 6.5 — 付款修复与 GPU 实验整合

基线 `29012da`。2026-12-13T17:20:04+08:00 保存 GPU 快照 `872f489`，以 PR #1 的 `f6a4bef` 为第一父提交整合为 `f026407`。两个文件共三处冲突均已解决：启动器保留设备选择和 Node 加载方式，基准保留模型预检及独立配对入口。配对专用参数缺少 `--paired-dir` 时直接报错，避免误写历史 CPU 结果。[学习指南](learning/phase-6.5-guide.md)

### 功能复验

2026-12-13T17:20:22+08:00 启动累计审计。首轮 13 项审计自测，新增入口互斥及参数误用测试后单独复跑 14/14。以下按不同用例计数，不重复累加首轮。

| 检查 | 通过数 | 关键观测 |
| --- | ---: | --- |
| 审计自测 | 14 | 包含错误命令不能启动 CPU 扫描 |
| Guardrail Vitest | 118 | 包含 1,500 次预算预留逐笔对照 |
| zkML pytest | 38 | 含真实 CPU 证明及篡改反例；模拟 CUDA 测试不计为 GPU 实测 |
| Forge | 34 | 原始 Halo2 验证器未改动 |
| Anvil HTTP | 8 | 含付款、拒绝、重试及余额守恒 |
| Chromium | 12 | 推理与验证中断均保留 −10,000 / +10,000 最小单位的付款凭证；只有正文哈希时不确认 |

共 224 项通过、0 跳过。7 个包类型检查、仪表盘生产构建通过。部署演练仅使用本地 Anvil：错链在签名前拒绝，验证交易 636,478 Gas，验证器 480,270 Gas，重试没有新增区块。

### 设备与复现边界

- CUDA 追踪器从 C 源码重新编译成功，补丁、wheel 和两套后端的 8 个动态库均通过构建清单摘要检查。没有重试许可申请，真实 GPU 证明仍[受阻](BLOCKER.md)。
- 单设备流程检查：`pnpm run bench:zkml --paired-dir .cache/phase-6.5/cpu-smoke --bundle-dir .cache/phase-6.5/bundles --devices cpu --repeats 1`。六组配置共 24 笔不同的验证交易，原生及链上正反例均通过，回执 548,874–549,220 Gas。完整配对校验器按预期拒绝缺少 GPU 的数据。
- 2026-12-13T17:28:25+08:00，`--check-models` 与本机独立重跑的三个 ONNX 摘要均一致，与历史 CPU 记录均不同。单设备配对流程与本机 CPU 扫描的全部五类摘要一致。测试并行运行，只判断正确性和制品一致性，不发布性能对比。

### 同机整合通过，跨机器严格复现未通过

2026-12-13T17:31:19+08:00，在同一台 AMD Ryzen 9 7945HX 上比较原 PR 与整合版。PR 源码从 `git archive f6a4bef` 导出，101 个文件与该提交一致。临时目录和工作区不在同一文件系统，首次尝试创建 SRS 硬链接失败，改为将制品复制到临时目录后重跑。两份代码独立重训、执行 18 笔证明试验、80 对支付案例并生成 3 张图。使用同一校验器检查：

```text
$ python benchmarks/check_results.py .cache/phase-6.5/pr-reference --compare .cache/phase-6.5/reproduction
Independent reproduction: matching configurations, held-out metrics and paired verdicts
```

与仓库中原始 Intel 记录相比，`bash scripts/audit_honesty.sh` 在最终比对退出 1，不能记为完整审计通过。差异只涉及 ONNX（18/18）、VK 和验证器源码（均为 resources 的 9/18）；settings、SRS、留出集指标和全部客户端判定一致。该差异在 PR 原版也存在，不是本次整合引入。未改动历史 CPU 基准和合约，未降低断言要求。

SHA-256 是文件字节的指纹，不是模型质量分数。不同指纹不能单独说明预测错误，但不能把不同批次的模型、电路、密钥和验证器当作同一套制品。部署时按同一构建的清单取用并重新验证。跨主机差异根因另行排查。

### 本机基准验收

2026-12-13T17:40:00+08:00 至 17:48:31，使用 `390e10b` 的测量程序，依次执行 `bench:zkml`、`bench:security` 和 `bench:plots`。实测输出先写到独立目录，核对 18 笔证明、160 次客户端观测及 3 张图后，更新 [正式基准](benchmarks/results)。后续仅以本机重复运行作为验收标准，不追求不同硬件的逐字节一致性。

- 环境：AMD Ryzen 9 7945HX，WSL2，Python 3.11.18，EZKL 23.0.5，Rayon 4 线程，Node.js 26.13.0，Foundry 1.10.1，solc 0.8.28。
- 六组配置的证明中位耗时为 411.43–1,864.37 ms，18 笔验证交易为 548,893–549,196 Gas。每组留出集 1,639 个钱包。
- 60 个恶意案例中，签名前阻止 30 个，结算后拒绝 30 个。20 个正常案例全部接受，VeriPay 端到端 p50/p95 为 1,578.81/1,601.27 ms，逐对减去 SDK 后为 +140.10/+179.75 ms。
- 审计仍严格比较 ONNX、settings、VK、SRS、验证器、质量指标和逐案判定。新增校验会从每轮的 20 条正常购买记录重算该轮延迟汇总，不要求两轮耗时相同。

验收提交 `599c56e6fb00285345bb564f7ea73f1bb9b6a72184aae9386814c4c978229b3c`。模型预检 3/3、7 个工作区类型检查和 Dashboard 构建通过。2026-12-13T17:49:40+08:00 至 17:59:32，运行 `bash scripts/audit_honesty.sh`，独立重训、证明、付款和绘图。原始运行与独立运行共 36 个不同验证交易哈希。两轮各 18 笔证明、160 条客户端观测、3 张图通过校验，固定字段和判定一致。

| 测试 | 通过 / 跳过 |
| --- | ---: |
| 审计自测（含修改证明平均耗时的反例） | 15 / 0 |
| Guardrail Vitest | 118 / 0 |
| zkML pytest | 38 / 0 |
| Forge | 34 / 0 |
| Anvil HTTP | 8 / 0 |
| Chromium | 12 / 0 |

部署演练仅使用 Anvil：验证交易 636,478 Gas，验证器 480,270 Gas，重试没有新增区块。没有广播到公开链，也没有把 CPU 结果当作 GPU 数据。

```text
bench:zkml: reproduced (270.755s wall)
bench:security: reproduced (232.381s wall)
bench:plots: reproduced (2.098s wall)
Independent reproduction: matching configurations, held-out metrics and paired verdicts
Honesty audit: PASS
```
