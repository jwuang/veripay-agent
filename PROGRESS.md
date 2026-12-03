# VeriPay-Agent 阶段记录

- [x] Phase 0 — VERIFIED · 工具链与审计
- [x] Phase 1 — VERIFIED · 确定性支付策略、滚动预算、防重放与文本隔离
- [ ] Phase 2 — PENDING · 模型与 EZKL 证明
- [ ] Phase 3 — PENDING · 合约与链上验证
- [ ] Phase 4 — PENDING · 端到端支付
- [ ] Phase 5 — PENDING · 定量实验
- [ ] Phase 6 — PENDING · 仪表盘、技术报告与测试网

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
