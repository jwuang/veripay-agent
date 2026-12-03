# Phase 0 · 在签名和证明之前，先验证工具链

## 核心概念翻译（CS 类比版）

- **pnpm workspace** 像一张 CMake target 依赖图。这里 `guardrail` 通过 `workspace:*` 使用同一仓库的 `shared`。根目录的递归类型检查会进入这两个包，各自按照自己的 `tsconfig.json` 执行 `tsc --noEmit`。
- **uv 虚拟环境与锁文件**解决两个问题。`.venv` 决定这个 Python 进程去哪里找库，类似动态链接器的搜索路径。`uv.lock` 记录各平台的依赖解析结果，使另一台机器能按相同条件选择版本。这里系统 Python 是 3.14，项目实际运行 3.11。
- **Foundry、Anvil 与 Gas** 可以用工具链和指令计数器来理解。Forge 编译并测试合约，Anvil 提供一个本地 EVM 节点。EVM 执行合约指令时消耗 Gas。本阶段只调用两个程序的 `--version`，因此 Gas 记为 **N/A**。
- **Git 暂存区与测试报告**提供两份不同的证据。`git add` 保存准备提交的字节，继续编辑工作文件不会自动覆盖这份副本。测试运行器另外生成 JUnit XML，每个 `testcase` 都能带有失败或跳过标记。审计分别检查提交内容与运行结果。

## 关键代码精读地图

下面两段共 61 行。先看 uv 怎样选择解释器和二进制包，再沿一次审计跟到最终的测试计数。

| 顺序 | 文件与行号 | 输入 → 输出，以及这样设计的原因 |
| --- | --- | --- |
| 1 | [zkml-service/pyproject.toml](../zkml-service/pyproject.toml#L1) 第 1–10 行 | `requires-python` 把解释器限制在 3.11 系列，四个直接依赖给出允许范围。`uv sync --locked` 会校验这些声明与锁文件是否仍一致，再准备环境。 |
| 2 | 同文件第 12–18 行 | 在本次 Linux 环境，`torch` 使用显式指定的 PyTorch CPU 索引，其他包仍按各自的来源解析。因此导入冒烟检查可以在没有 GPU 的机器上复跑。 |
| 3 | [scripts/audit_honesty.py](../scripts/audit_honesty.py#L89) 第 89–99 行 | 审计读取阶段状态和文件是否存在。Phase 0 可以报告验证器尚未到期。到了 Phase 2，缺文件或行数不超过 200 都会终止审计。生成来源和密码学正确性还需要后续阶段的真实证明测试。 |
| 4 | 同文件第 119–130 行 | `run_suite` 启动真正的测试进程并记录单调时钟。Forge 的 XML 从标准输出写入文件，另外两个运行器自行写报告。非零退出立即报错，成功退出才进入报告解析。 |
| 5 | 同文件第 102–116 行，再回到第 131 行 | 先逐个检查 `testcase`，再检查套件级汇总，这样两种位置的跳过标记都能拦住。空报告也会报错。函数返回实际用例数后，调用方才打印通过数与墙钟耗时。 |

## 10 分钟动手实验（Break-It Labs）

两个实验都从仓库根目录运行。

**实验一 · 切断 Python 的包搜索路径。** 先按项目配置运行，再给同一个解释器加上 `-S`。

```sh
export UV_CACHE_DIR="$PWD/.cache/uv"
uv run --locked --project zkml-service python -I -c 'import sys, ezkl; print(sys.prefix != sys.base_prefix, ezkl.__version__)'
uv run --locked --project zkml-service python -I -S -c 'import ezkl'
```

本次第一条 Python 命令输出 `True 23.0.5`。第二条退出 1，末行为 `ModuleNotFoundError: No module named 'ezkl'`。`-S` 让 Python 跳过 `site` 初始化，因此项目的 site-packages 没有进入导入路径。再运行第一条即可恢复成功。

**实验二 · 让 Vitest 留一个用例待办，看谁会拒绝。** 下面只新增一个临时用例，Python 退出 `with` 时会移除它。

```sh
python3 - <<'PY'
import subprocess, tempfile

with tempfile.NamedTemporaryFile("w", dir="packages/guardrail/test", suffix=".test.ts") as probe:
    probe.write('import { it } from "vitest";\nit.todo("phase0-lab");\n')
    probe.flush()
    run = subprocess.run(["bash", "scripts/audit_honesty.sh"], text=True,
                         stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    print(run.stdout, end="")
    print("audit exit =", run.returncode)
    if run.returncode != 1 or "phase0-lab: skipped" not in run.stdout:
        raise SystemExit("Unexpected lab outcome")
PY
bash scripts/audit_honesty.sh
```

观察 `Honesty audit: FAIL: phase0-lab: skipped` 和 `audit exit = 1`。Vitest 把待办案例写成 JUnit 的 `skipped`。最后一条命令重新发现原来的测试，结尾应为 `Honesty audit: PASS`。

## 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **已有依赖时测试全绿，为什么还要从空的 node_modules 安装一次？** 开发机上的原生二进制可能早已准备好。冻结安装仍要检查安装脚本的执行许可。本次空目录复验使用现有包缓存，并验证了锁定版本 `esbuild@0.25.12` 的构建许可。[pnpm 构建设置](https://pnpm.io/settings/build#allowbuilds)
2. **队友用相同的 Python 源码，却导入了另一版 PyTorch，先比较什么？** 在双方机器上比较项目解释器的 `sys.executable`、`sys.prefix`、锁文件和实际包版本，再检查平台条件选中了哪份 wheel。机器上同时装多个解释器时，裸跑 `python3` 和 `uv run python` 可能进入不同的环境。[uv 项目结构与锁文件](https://docs.astral.sh/uv/concepts/projects/layout/)
3. **展示 Forge 的版本和 87 条 TypeScript 测试，能给出 Halo2 的验证成本吗？** 这些测量只覆盖工具可用性和 TypeScript 行为。需要把 EZKL 生成的 calldata 交给实际 EVM 验证器执行，再读出 Gas，同时用变异 calldata 验证拒绝路径。Phase 0 的记录应保留这个测量边界。
