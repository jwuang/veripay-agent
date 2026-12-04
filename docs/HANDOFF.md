# VeriPay-Agent 公开链验真与 GPU 部署交接

Phase 6 本地验收提交为 `850314b560e2`，验收记录为 `370208fbb545`。累计 203 项检查通过，0 项跳过。下面两项可以独立进行，公开链验真可以直接使用现有 CPU 生成的证明。[Phase 6 验收记录](../PROGRESS.md#phase-6-验收)

| 工作 | 你需要准备 | 完成时可以交给下一位读者的证据 |
| --- | --- | --- |
| Base Sepolia 公开链验证（Phase 6 可选项） | 专用测试钱包、少量 Base Sepolia 测试 ETH、HTTPS RPC | README 中两条可打开的 Basescan 交易链接，以及与其一致的公开部署清单 |
| GPU 部署与性能优化 | 可运行 NVIDIA CUDA 的 Linux 主机、安装和运行权限 | 用 GPU 服务完成一次真实购买，同机 CPU/GPU 配对数据、CUDA 执行记录及端到端耗时 |

## 一、领取测试 ETH，在 Base Sepolia 验证一次

1. **先在本地确认部署材料齐全。** 在仓库根目录按 README 安装锁定的 JS、Python、Solidity 依赖、Foundry 及原生 solc。在新机器上依次运行下面两条命令。第一条会生成缺失的模型、证明及与 Solidity 验证器配套的 calldata。初次生成需要联网下载公共 SRS。第二条在一次性 Anvil 上演练部署，成功输出包括 `wrong chain rejected before signing` 和 `retry mined zero blocks`。[环境与安装](../README.md#run-the-payment-inspector)

   ```sh
   pnpm run demo:local
   pnpm run deploy:sepolia --rehearse
   ```

2. **由钱包持有人领币。** 创建仅用于本项目的测试钱包，从 Base 官方水龙头列表选择 **Base Sepolia**，把测试 ETH 领到该钱包的公开地址。网络链 ID 为 `84532`，可在钱包或区块浏览器确认到账。本次部署合约、注册代理和调用验证合约只需测试 ETH 支付 Gas。若以后另做公开链 x402 支付演示，再给独立买方准备 Base Sepolia 测试 USDC。[官方领币入口](https://docs.base.org/get-started/get-funds#testnet-base-sepolia) · [网络参数](https://docs.base.org/get-started/connect-to-base)

3. **在广播机器上配置签名者。** 先在仓库根目录运行下面三条命令，再用本地编辑器打开 `.env`。将 `BASE_SEPOLIA_RPC_URL` 设为 `https://sepolia.base.org` 或自己的 Base Sepolia HTTPS RPC，将 `BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY` 设为刚领币地址对应的带 `0x` 前缀的私钥。私钥只保存在本机受限文件中，水龙头只需公开地址。`.env.example` 标记为 `LOCAL_ANVIL_ONLY` 的账户只用于本地链。[环境变量示例](../.env.example)

   ```sh
   (umask 077 && touch .env)
   chmod 600 .env
   git check-ignore .env
   ```

4. **广播并核对链上结果。** 确认钱包和网络后，在仓库根目录运行 `pnpm run deploy:sepolia`。脚本核对链 ID、创世区块，在官方 RPC 等待两次确认，再按回执区块读回注册表。它要求记录存在、`valid=true`、验证段 Gas 大于 100,000，且记录摘要等于本次 calldata 的 Keccak-256。成功后会生成 `contracts/deployments/base-sepolia.json`。[部署器](../packages/shared/deploy_sepolia.ts)

   余额不足时给原部署地址补测试 ETH。若 RPC 超时，保留同一签名者、合约版本、原来的 `calldata.hex` 和本机 `contracts/broadcast/veripay-sepolia/`，重跑同一命令会先查已签交易的哈希。若回执为 `reverted`、nonce 已被其他交易使用或出现 `Existing deployment intent differs`，保留签名记录并排查对应交易，再决定如何恢复。

5. **把两条真实链接贴进 README。** 下列命令从刚生成的清单输出可粘贴的 Markdown。第一笔的合约创建地址应等于 `halo2Verifier`。第二笔的目标应等于 `zkValidationHook`。在该笔回执中，核对 `validationRegistry` 发出的 `ValidationRecorded` 为 `valid=true`，`ValidationEvidence` 的验证者和 calldata 摘要分别等于清单中的 `providerWallet`、`requestHash`。将两条链接贴到 README 的 **Verification and Base Sepolia** 段并更新待验证状态。在 `PROGRESS.md` 记录日期、链 ID、`gasUsed`（整笔验证交易）和 `verifierGas`（合约内验证段）。将公开 JSON 与文档一起提交，签名广播目录保留在本机。[README 回填位置](../README.md#verification-and-base-sepolia) · [链上事件定义](../contracts/src/erc8004/ValidationRegistry.sol)

   ```sh
   python3 - <<'PY'
   import json, re
   from pathlib import Path
   run = json.loads(Path("contracts/deployments/base-sepolia.json").read_text())
   assert run["chainId"] == 84532 and int(run["gasUsed"]) >= int(run["verifierGas"]) > 100_000
   for title, field in [("Halo2 verifier deployment", "verifierDeploymentTx"),
                        ("ZkValidationHook proof verification", "verificationTx")]:
       tx = run[field]
       assert re.fullmatch(r"0x[0-9a-fA-F]{64}", tx)
       print(f"- [{title}](https://sepolia.basescan.org/tx/{tx})")
   PY
   ```

## 二、在 GPU 主机部署证明服务，测量实际收益

优先优化 `ezkl.prove`。已提交的 20 笔正常 VeriPay 请求在 CPU 上平均耗时 **2.483 秒**，其中生成证明平均 **1.929 秒**，约占 **77.7%**。这是两组均值的比值。GPU 的速度与显存等拿到设备后测量。[逐笔 CPU 数据](../benchmarks/results/security_bench.json) · [原定 GPU 实验设计](../PROGRESS.md#phase-5-定量实验)

### 在新主机复现现有 CPU 结果

在 GPU 主机检出本仓库，按上节安装依赖并运行 `pnpm run demo:local`。记录 `git rev-parse HEAD`、CPU 型号、`nvidia-smi` 显示的 GPU、显存和驱动版本，以及实际 CUDA 工具链版本。若要先复现 Phase 5，可顺序运行以下命令，在独立目录保留 CSV、JSON 和三张图。现有扫描每个样本只证明一次，退出时会删除临时电路和 PK。正式计算加速比时，须按下文保存电路并重新采集两端数据。

```sh
(
  set -eu
  unset ENABLE_ICICLE_GPU ICICLE_BACKEND_INSTALL_DIR
  export RAYON_NUM_THREADS=4
  mkdir -p .cache
  BENCH_RESULTS_DIR=$(mktemp -d "$PWD/.cache/handoff-cpu.XXXXXX")
  export BENCH_RESULTS_DIR
  echo "$BENCH_RESULTS_DIR"
  pnpm run bench:zkml
  pnpm run bench:security
  pnpm run bench:plots
  uv run --project zkml-service --locked python benchmarks/check_results.py "$BENCH_RESULTS_DIR"
)
```

### 启动 GPU 服务并跑通一笔购买

1. 在 GPU 主机安装与 EZKL **v23.0.5** 锁定的 ICICLE runtime **3.7.0** 兼容的 CUDA 后端，将实际后端目录导出为 `ICICLE_BACKEND_INSTALL_DIR`。[EZKL 依赖锁](https://github.com/zkonduit/ezkl/blob/v23.0.5/Cargo.lock) · [ICICLE 后端安装指南](https://dev.ingonyama.com/3.7.0/icicle/install_gpu_backend)

   准备兼容 Python 3.11 的 v23.0.5 GPU wheel。可按该 tag 的上游流程构建，Maturin 特性为 `python-bindings,gpu-accelerated`。记录源码 tag、wheel 的 SHA-256 和后端版本，将 wheel 的绝对路径导出为 `EZKL_GPU_WHEEL`。[上游 GPU wheel 构建流程](https://github.com/zkonduit/ezkl/blob/v23.0.5/.github/workflows/pypi-gpu.yml) · [上游设备选择](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/execute.rs#L83-L97)
2. 下列命令供目标机使用。它创建独立的 Python 环境，用 GPU wheel 提供 `import ezkl`，复用 CPU 已生成的电路和密钥，并在回环地址启动 FastAPI。保留这个终端运行服务。

   ```sh
   (
     set -eu
     : "${EZKL_GPU_WHEEL:?请先设置 GPU wheel 的绝对路径}"
     : "${ICICLE_BACKEND_INSTALL_DIR:?请先设置 ICICLE CUDA 后端目录}"
     gpu_env="$PWD/.cache/ezkl-gpu-venv"
     UV_PROJECT_ENVIRONMENT="$gpu_env" uv sync --project zkml-service --locked --python 3.11 --no-install-package ezkl
     uv pip install --python "$gpu_env/bin/python" --no-deps "$EZKL_GPU_WHEEL"
     export ENABLE_ICICLE_GPU=true ICICLE_BACKEND_INSTALL_DIR
     "$gpu_env/bin/python" -c 'import ezkl; print(ezkl.__version__, ezkl.__file__); assert ezkl.__version__ == "23.0.5"'
     "$gpu_env/bin/python" -m uvicorn --app-dir zkml-service/src app:app --host 127.0.0.1 --port 8000
   )
   ```

3. 在第二个终端用 README 的请求检查 `/health`、`/infer-and-prove` 和 `/verify`。正常证明应返回 `verified: true`，改动证明应返回 `verified: false`。用 CUDA profiler（如 Nsight Systems）跟踪服务进程，给实际 `ezkl.prove` 调用加计时标记，在该请求的证明区间确认 CUDA kernel 执行。上游 Python 绑定直接调用证明函数，CLI 的设备初始化走单独入口。若只有 HTTP 成功而未捕获 kernel，记录为「服务已通，GPU 待确认」，先检查后端加载和 Python 入口。必要时在服务中接入显式初始化 CUDA 的同版本证明入口，再用同一请求复核。[API 请求示例](../README.md#verify-phase-2) · [Python 绑定](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/bindings/python.rs#L1055-L1070) · [CLI 设备初始化](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/execute.rs#L118-L123)
4. 保持这个服务运行。按 README Phase 3 启动持久 Anvil 并部署合约，再按 Phase 4 为买方铸造 MockUSDC、分终端启动 facilitator、gateway 和 client。网关与客户端使用 `NETWORK_MODE=local` 和 `ZKML_SERVICE_URL=http://127.0.0.1:8000`。自动演示入口会另起一个 prover，这里使用手动启动的 GPU 服务。在购买前后查询 MockUSDC 的 `balanceOf`，买方和收款方应分别变化 −10,000 / +10,000 个最小单位。客户端应记录 HTTP 402 → 200、付款与验证交易哈希，以及 `nativeValid` 和 `onchainValid` 均为真。[部署本地合约](../README.md#verify-phase-3) · [启动支付服务](../README.md#verify-phase-4)

### 将 GPU 接入基准并决定如何部署

- **接手开发。** 现有 `bench:zkml` 和 `bench:security` 都只接受 CPU。为两个入口和启动器增加明确的后端及解释器选择，使客户端基准实际调用刚验证的 GPU 服务。校验器按设备检查原始数据和 kernel 证据，绘图按实际后端标注。请求 GPU 却回退 CPU 时该轮应失败。[证明计时](../zkml-service/src/ezkl_utils.py) · [启动器](../scripts/demo_local.py) · [zkML 基准](../benchmarks/run_zkml_bench.py) · [客户端基准](../benchmarks/run_security_bench.ts) · [校验器](../benchmarks/check_results.py)
- **配对测量。** 先让扫描器持久化六组电路、PK 和留出样本，并让校验器按配置、样本和重复编号核对两端记录。用 ONNX、规范化 settings、VK、SRS 和 Solidity 摘要对齐原始 CSV。同一台机器、同一提交上依次测 CPU 和 GPU，复用同一 PK、同一留出集与样本 4537、3125、59。分别记录冷启动，再在各自已预热的 prover 进程内，为每个配置的每个样本独立证明至少五次。报告每组的 p50/p95、同机 CPU p50 ÷ GPU p50、进程峰值 RSS、GPU 峰值显存、证明字节数及实付 Gas。保留有效证明通过、单字节变更被拒的原生和 Anvil 结果。[CPU 参考 CSV](../benchmarks/results/zkml_bench.csv)
- **发布结果。** 在两种后端各跑 80 对客户端案例，核对逐案判定与余额守恒，再比较 20 个正常请求的 VeriPay 端到端 p50/p95。按实测结果说明哪些模型受益、小模型是否有启动或传输开销。将逐次数据、运行命令、硬件版本和 profiler 证据索引放到独立的 GPU 结果目录，在 README、技术报告和 `PROGRESS.md` 回填结论。若速度相当或更慢，照实列出，部署时可为该配置选用 CPU。[技术报告](TECHNICAL_REPORT.md)

提交后续验收结果前，在新机器按 README 安装 Chromium headless shell，暂存本次公开证据。在 CPU 锁定环境运行 `env -u ENABLE_ICICLE_GPU -u ICICLE_BACKEND_INSTALL_DIR bash scripts/audit_honesty.sh`，另存 GPU 实验结果。同一故障经过五种针对性修复仍持续时，按约定写入 `BLOCKER.md`，保留脱敏的错误日志并暂停该项。[累计审计环境](../README.md#verification-and-base-sepolia) · [自纠与熔断规则](../AGENT_HARNESS.md)
