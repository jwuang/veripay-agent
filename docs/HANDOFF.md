# VeriPay-Agent 公开链验真与 GPU 部署交接

Phase 16 已完成一次 0.01 测试 USDC 购买和链上验真。只读复核用 `pnpm run pay:sepolia --verify`，无需新钱包或充值。[结算](https://sepolia.basescan.org/tx/0x7a37b9d9d79413bd8b3113eb0d6ad3734cfdcf4827b9379cd3a65388fa389fc8) · [买方验真](https://sepolia.basescan.org/tx/0xbb87b7cc76d93e7270541679d03165b9b7ce7f40ba51e65ebc264fbc500299ec) · [付款清单](../contracts/deployments/base-sepolia-payment.json) · [操作指南](../learning/phase-16-guide.md)。注意下方的重新部署会替换本地部署清单，与已发布的购买凭证不再匹配。

Phase 7 已使用 CPU 证明完成公开链验真。[验证器部署](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c) · [证明验证](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e) · [部署清单](../contracts/deployments/base-sepolia.json)。GPU 实测仍待许可，与这次验真无关。

**只想检查已发布的结果？** 在安装 JS 依赖后运行 `pnpm run verify:sepolia`，无需私钥或领币。应看到 `block 71279248, agent 1, valid=true` 和 `636478 receipt, 480270 verifier`。下方第一节是重新部署流程，使用新钱包重新部署会产生新交易并替换本地清单。

| 工作 | 你需要准备 | 完成时可以交给下一位读者的证据 |
| --- | --- | --- |
| Base Sepolia 公开链验证（Phase 7） | 专用测试钱包、少量 Base Sepolia 测试 ETH、HTTPS RPC | README 中两条可打开的 Basescan 交易链接，以及与其一致的公开部署清单 |
| GPU 部署与性能优化 | 可运行 NVIDIA CUDA 的 Linux 主机、安装和运行权限 | 用 GPU 服务完成一次真实购买，同机 CPU/GPU 配对数据、CUDA 执行记录及端到端耗时 |

## 一、领取测试 ETH，在 Base Sepolia 验证一次

1. **先在本地确认部署材料齐全。** 在仓库根目录按 README 安装锁定的 JS、Python、Solidity 依赖、Foundry 及原生 solc。在新机器上依次运行下面两条命令。第一条会生成缺失的模型、证明及与 Solidity 验证器配套的 calldata。初次生成需要联网下载公共 SRS。第二条在一次性 Anvil 上演练部署，成功输出包括 `wrong chain rejected before signing` 和 `retry mined zero blocks`。[环境与安装](../README.md#run-the-payment-inspector)

   ```sh
   pnpm run demo:local
   pnpm run deploy:sepolia --rehearse
   ```

2. **在本机生成专用测试钱包。** 在仓库根目录运行以下命令，不用 sudo，也不用安装浏览器钱包。它会新建权限为 600 的 `.env`，写入官方 RPC 和新私钥，只显示公开地址，不会联网签名或转账。只用于测试，绝不要存入真实资产。文件是明文，请妥善保管，勿截图、粘贴到聊天或提交到 Git。

   ```sh
   pnpm run deploy:sepolia --init-wallet
   ```

   如果已有 `.env` 或已设置部署环境变量，命令会拒绝覆盖。可先执行下方的 `--check`。如需手动配置，用本机编辑器设置 `BASE_SEPOLIA_RPC_URL=https://sepolia.base.org` 与 `BASE_SEPOLIA_DEPLOYER_PRIVATE_KEY`（专用测试钱包私钥，带 0x 前缀），再执行 `chmod 600 .env` 和 `git check-ignore .env`。不要使用 Anvil 示例账户。

3. **领取免费测试 ETH 并只读核对。** 从 [Base 官方水龙头列表](https://docs.base.org/get-started/get-funds#testnet-base-sepolia) 选择 **Base Sepolia**（84532），只填上一步的公开地址。不要选 Base 主网或 Ethereum Sepolia。本阶段只需要测试 ETH 支付 Gas，不需要测试 USDC。检查下方命令显示的地址与领币地址一致、余额大于零。非零余额不保证足够完成全部交易。

   ```sh
   pnpm run deploy:sepolia --check
   ```

4. **仅在决定公开部署后广播。** 运行不带参数的 `pnpm run deploy:sepolia`。脚本核对链 ID，并按官方 RPC 最新的 finalized 区块高度比对两端区块哈希，不依赖已裁剪的创世区块。它在官方 RPC 等待两次确认，再按回执区块读回注册表。记录必须存在、`valid=true`、验证段 Gas 大于 100,000，且摘要等于本次 calldata 的 Keccak-256。成功后才生成 `contracts/deployments/base-sepolia.json`。[部署器](../packages/shared/deploy_sepolia.ts)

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

优先优化 `ezkl.prove`。本机 20 笔正常 VeriPay 请求在 CPU 上平均耗时 **1.579 秒**，其中生成证明平均 **1.173 秒**，约占 **74.3%**。这是两组均值的比值。GPU 的速度与显存等许可恢复后再测量。[逐笔 CPU 数据](../benchmarks/results/security_bench.json) · [原定 GPU 实验设计](../PROGRESS.md#phase-5-定量实验)

### 在本机独立复测 CPU 基准

唯一正式基准为本机 AMD Ryzen 9 7945HX（WSL2）。按上节安装依赖并运行 `pnpm run demo:local`。顺序运行以下命令，在独立目录保留 CSV、JSON 和三张图。普通扫描每个样本只证明一次，退出时会删除临时电路和 PK。计算加速比时，须按下文保存电路并在同机重新采集两端数据。

```sh
(
  set -eu
  unset ENABLE_ICICLE_GPU ICICLE_BACKEND_INSTALL_DIR BENCH_DEVICE BENCH_SECURITY_FILENAME
  export VERIPAY_PROVER_DEVICE=cpu RAYON_NUM_THREADS=4
  mkdir -p .cache
  BENCH_RESULTS_DIR=$(mktemp -d "$PWD/.cache/handoff-cpu.XXXXXX")
  export BENCH_RESULTS_DIR
  echo "$BENCH_RESULTS_DIR"
  pnpm run bench:zkml
  pnpm run bench:security
  pnpm run bench:plots
  uv run --project zkml-service --locked python benchmarks/check_results.py --compare "$BENCH_RESULTS_DIR"
)
```

### 启动 GPU 服务并跑通一笔购买

本机上次在 ICICLE 3.7.0 申请 CUDA 许可证时超时，**还没有 GPU 证明或加速比**。先看 [阻塞记录](../BLOCKER.md) 和 [构建清单](../benchmarks/results-gpu/hardware_and_build.json)。不要将许可证、私钥、编译缓存或原始主机日志提交到仓库。

1. 在 EZKL v23.0.5 源码（提交见清单）应用 [Python 设备初始化补丁](../benchmarks/results-gpu/ezkl_v23.0.5_python_gpu_init.patch)，用 Maturin 的 `python-bindings,gpu-accelerated` 构建 wheel。记录实际 SHA-256。准备匹配的 ICICLE 前端动态库、CUDA 后端和有效许可；设置 `ICICLE_FRONTEND_LIB_DIR`、`ICICLE_BACKEND_INSTALL_DIR` 与 `EZKL_GPU_WHEEL` 的绝对路径。[上游工作流](https://github.com/zkonduit/ezkl/blob/v23.0.5/.github/workflows/pypi-gpu.yml) · [ICICLE 后端](https://dev.ingonyama.com/3.7.0/icicle/install_gpu_backend)
2. 在项目根目录配置独立环境。CUPTI 追踪器还需要 GCC、CUDA 12 开发头文件与驱动。不要用 GPU wheel 覆盖 CPU 环境。

   ```sh
   (
     set -eu
     : "${EZKL_GPU_WHEEL:?需要 GPU wheel}"
     : "${ICICLE_FRONTEND_LIB_DIR:?需要 ICICLE 前端库}"
     : "${ICICLE_BACKEND_INSTALL_DIR:?需要 ICICLE CUDA 后端}"
     gpu_env="$PWD/.cache/ezkl-gpu-venv"
     UV_PROJECT_ENVIRONMENT="$gpu_env" uv sync --project zkml-service --locked --python 3.11 --no-install-package ezkl
     uv pip install --python "$gpu_env/bin/python" --no-deps "$EZKL_GPU_WHEEL" \
       nvidia-cuda-runtime-cu12==12.9.79 nvidia-cuda-cupti-cu12==12.9.79
     python3 scripts/demo_local.py --device gpu --zkml-python "$gpu_env/bin/python" \
       --cuda-trace-dir "$PWD/benchmarks/results-gpu/profiler/purchase"
   )
   ```

3. 启动器自动运行一次性 Anvil、证明服务和支付演示。也可用 `--zkml-url http://127.0.0.1:8000` 复用同机服务，此时追踪目录由该服务的 `VERIPAY_CUDA_TRACE_DIR` 决定。检查 `/prover-status`：配置为 GPU 不代表已经执行；成功证明后必须看到 CUDA 设备和新增的 kernel。不要把 CPU 回退算成 GPU 数据。
4. 保留正常购买的原始 JSON（场景 `happy`），核对 HTTP 402 → 200、双方余额变化 −10,000 / +10,000、原生与链上验证，以及本次证明的 CUPTI 记录。将对应追踪文件相对于结果目录的路径记为 `profilerTrace`，连同原始字段保存为 `benchmarks/results-gpu/live_gpu_purchase.json`。演示会发起多笔交易，不要拿最后一笔的追踪文件代替第一笔。没有对应记录就不要发布。

### 配对测量与验收

- **仅验证流程。** 在 CPU 环境运行 `pnpm run bench:zkml --paired-dir .cache/cpu-smoke --bundle-dir .cache/cpu-bundles --devices cpu --repeats 1`。这只检查六组电路的冷、热启动和验真，不构成配对结果。模型预检 `pnpm run bench:zkml --check-models` 是独立模式，不能与 `--paired-dir` 混用。
- **正式实验。** 成功完成 GPU 购买后，依次执行构建清单的 `commandsOnceUnblocked`。两端复用同机同一组模型、电路、PK 和留出样本，先测冷启动，再对样本 4537、3125、59 各重复至少五次。校验器要求同机两端的 ONNX、settings、VK、SRS、验证器摘要一致；settings 和 SRS 还须与本机 CPU 基线一致。
- **发布条件。** 每台设备跑完 80 对客户端案例，核对逐案判定、余额、证明和追踪证据，运行 `uv run --project zkml-service --locked python benchmarks/check_results.py --paired-dir benchmarks/results-gpu`。验证通过后再报告同机 p50/p95、峰值内存和显存、Gas 与加速比。保留原始 CPU 基线。

提交前另行运行 `env -u ENABLE_ICICLE_GPU -u ICICLE_BACKEND_INSTALL_DIR bash scripts/audit_honesty.sh`。如有差异，保留独立输出与错误报告，勿修改历史数据或放宽校验。
