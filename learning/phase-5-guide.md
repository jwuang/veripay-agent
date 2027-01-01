# Phase 5 学习指南 · 如何给一次可验证推理定价

## 1. 核心概念翻译（CS 类比版）

- **量化与校准（quantization / calibration）**。可以把分类器想成同一程序的两个编译目标。PyTorch 用浮点数，EZKL 把权重和输入映射到有限域中的定点数。两种校准目标都尝试尺度 6、8、10，然后各自选择配置。把相同的 1,639 个留出钱包分别交给浮点模型和实际电路，才能看出舍入让哪些预测越过了分类边界。Accuracy 看类别，ROC AUC 看高风险分数的排序。
- **证明成本与验证成本（prover / verifier）**。类似编译器花时间生成一个带证据的结果，另一个进程检查证据。Linux 的进程峰值 RSS 计入 prover、运行时和密钥驻留的主存。EVM 的 Gas 衡量链上的执行和交易数据成本。每份 proof 有 3,072 字节，三种网络宽度的链下证明时间可以明显不同。
- **规范化顺序与验证密钥（canonical ordering / VK）**。两个集合即使包含相同区间，编译器也可能按不同顺序给表分配列。实测只把 `[-1, 1]` 与 `[0, 255]` 换序就复现了两个验证器摘要。编译前排序，并同时核对 settings、VK、SRS 与源码摘要，用来判断本机独立重建的验证器是否一致。
- **配对实验（paired benchmark）**。把一次性 Anvil 的快照理解为数据库事务的保存点。两个客户端用同一个请求 ID、特征、报价和初始余额依次运行。每次归还快照、重建账本并隔离拒绝名单。小时预算和重复请求的用例会先完成一笔真实交易，让待测请求碰到已经存在的状态。
- **混淆矩阵与支付时序（confusion matrix / upfront settlement）**。把攻击当作阳性。签名前拦截和付款后隔离都计入召回率，只有前者可以避免本次扣款。看 JSON 的 `verdict`、签名数和两方余额，就能把分类结果对应到用户实际承担的成本。

## 2. 关键代码精读地图

下面三段共 84 行，沿一份模型输出和一笔付款读下去。

1. **浮点分数 → 电路质量。** 第 96–102 行按原顺序收集多个进程从真实 witness 读出的 logits，进程池在计时证明前退出。第 103–109 行检查形状和有限值，用相同标签分别计算两套准确率、ROC AUC 和有符号差值。量化偶尔让某个边界样本改判正确，因此差值可以为负。 [run_zkml_bench.py 第 96–109 行](../benchmarks/run_zkml_bench.py#L96-L109)
2. **单个留出钱包 → 链上回执。** 第 112–123 行生成 witness、启动独立 prover、原生验真并编码 calldata。第 126–133 行核对 EVM 返回值与交易回执。第 134–151 行用 ABI 偏移定位第一个公开实例，核对它与原生 proof 的字段一致，再翻转一个字节要求拒绝，排除只改到 ABI 填充的假反例。 [run_zkml_bench.py 第 112–151 行](../benchmarks/run_zkml_bench.py#L112-L151)
3. **已签请求 → 余额、事件与耗时。** 第 173–184 行用单调时钟包住客户端调用，并在计时区间外独立查询双方余额、签名数和 HTTP 状态。第 185–195 行从 MockUSDC 回执核对 Transfer 和 AuthorizationUsed。第 196–201 行把嵌套在 policy 内的 registry 查询只算一次，剩余时间归入其他请求工作。 [run_security_bench.ts 第 173–201 行](../benchmarks/run_security_bench.ts#L173-L201)

## 3. 10 分钟动手实验（Break-It Labs）

**本机复测前先检查模型。** 在仓库根目录执行 `pnpm run bench:zkml --check-models`。它用临时目录重训三个模型，逐一比较导出的 ONNX 与本机基准 CSV 中的 SHA-256。模型一致后还需核对设置、验证密钥、SRS 和 Solidity 源码，才能确认电路产物一致。

本项目以本机 AMD Ryzen 9 7945HX 的测量为唯一验收基准。如果输出 `ONNX exports differ`，先记录 Python、PyTorch、CPU 和两份摘要。分类准确率相同也可能对应不同的模型字节。按 [独立目录复测步骤](../docs/DEVELOPER_GUIDE.md#reproduce-the-phase-5-cpu-benchmarks) 保存新结果，排查差异，不要用新文件覆盖参考值。

**实验一。保持 proof 不变，只改公开输入。** 在仓库根目录运行。已有 Phase 2 产物和本机工具即可复现。

```sh
export PATH="$PWD/.tools/foundry:$PATH"
if [ -x "$PWD/.tools/solc/solc" ]; then export FOUNDRY_SOLC="$PWD/.tools/solc/solc"; fi
(cd contracts && forge test --match-test 'test(RealEzklCalldataRecordsSuccessAndCostsOver100kGas|UnchangedProofRejectsChangedPublicInput)' -vv)
```

本机两项均通过。正常包输出 `Halo2 staticcall gas (valid proof): 472173`，改一个公开输入输出 `Halo2 staticcall gas (changed public input): 472088`。后者记录 false。它几乎做完了整段密码学计算，说明失败也可能昂贵。

**实验二。把一笔实付余额改差一个最小单位。** 下面的临时副本在命令结束时自动清理。观察校验器如何发现仍能解析、格式正确的一份错误实验报告。

```sh
uv run --project zkml-service --locked python - <<'PY'
import json, pathlib, shutil, subprocess, sys, tempfile
check = [sys.executable, "benchmarks/check_results.py"]
with tempfile.TemporaryDirectory() as work:
    folder = pathlib.Path(work) / "results"
    shutil.copytree("benchmarks/results", folder)
    subprocess.run([*check, str(folder)], check=True)
    path = folder / "security_bench.json"
    report = json.loads(path.read_text())
    after = report["rows"][0]["guarded"]["balanceAfter"]
    after[1] = str(int(after[1]) + 1)
    path.write_text(json.dumps(report))
    failed = subprocess.run([*check, str(folder)], capture_output=True, text=True)
    assert failed.returncode and "balance conservation" in failed.stderr
    print(failed.stderr.splitlines()[-1])
PY
```

第一次校验会显示 `18 proof trials, 160 client observations, 3 figures reconciled`。第二次会显示 `ValueError: ok-minimum-price/guarded: balance conservation`。即使攻击命中数一项未变，收款方多出的一个单位也足以推翻这份记录。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **如何解释模型变大后验证 Gas 大致持平？** 实验固定了 12 个公开输入和 2 个公开 logits，各组 proof 都为 3,072 字节。可以分别比较电路行数、进程 RSS 和验证回执。Small/resources 与 Large/accuracy 的 `logrows` 分别为 10 和 13，18 笔交易都在约 54.9 万 Gas 附近。在这份合成留出集上，Large 从 resources 改用 accuracy 校准，多判对 8 个钱包。Small 的同一改动少判对 1 个。校准优化的数值误差和二分类准确率值得分别报告。
2. **100% 召回率能给出哪些保证？** 在这份固定语料的 60 个攻击中，VeriPay 签名前阻断 30 个、付款后拒绝 30 个，20 条正常请求全部放行。x402 基线自身阻止了 6 个错误网络或资产的报价。10 个完整性反例中，有 7 个仍有可通过 EVM 的证明，客户端把它们与请求、模型或声称的预测绑定后才拒绝。这些计数描述这 80 个案例的行为。
3. **换 GPU 后怎样报告加速比？** 在同一台有 GPU 的机器先重跑 CPU，然后固定 ONNX、settings、VK、SRS 和样本，验证 ICICLE 的 CUDA 后端确实为 prover 执行了 kernel。把冷启动、预热后 p50/p95、主存峰值和显存峰值分列，逐份核对原生验证和链上正反例。当前 GPU 耗时、显存与加速比均待测。 [GPU 复测计划](../PROGRESS.md#phase-5-定量实验)

免费延伸阅读可从官方绑定的 `gen_witness`、`prove`、`encode_evm_calldata` 和固定版本的设备选择函数入手。 [EZKL Python API](https://pythonbindings.ezkl.xyz/en/stable/) · [EZKL v23.0.5 设备选择](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/execute.rs#L79-L92)
