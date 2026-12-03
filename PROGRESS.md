# VeriPay-Agent 阶段记录

- [x] Phase 0 — VERIFIED · 工具链与审计
- [ ] Phase 1 — PENDING · 已有 TypeScript 实现，等待按新规程验收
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

## Phase 1 复核待办

原有 87 项测试已随 Phase 0 回归。按新规程验收时还需补齐独立学习指南、逐条核对安全规则的正反例，并记录该阶段的提交。代码检查发现，账本已对时钟函数抛错返回 `CLOCK_UNAVAILABLE`，现有时钟测试直接覆盖的是时间回拨。可补一个时钟抛错后恢复、同一请求仍可正常申请的配对用例。[账本](packages/guardrail/src/spendLedger.ts#L26) · [现有测试](packages/guardrail/test/policyEngine.test.ts#L198)
