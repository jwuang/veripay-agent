# Phase 2 · 给一次模型推理附上可验证的证据

## 1. 核心概念翻译（CS 类比版）

- **ONNX 与定点量化（quantization）**。把 ONNX 当作编译器的计算图 IR。这张 opset-10 图接收静态形状 `[1,12]`，经过三次线性变换、两次 ReLU，输出两个 logits。EZKL 把浮点图编译成整数运算约束。本次输入尺度为 8，一个量化单位等于 `1/256`。请求中的 `0.42` 对应整数 `108`，解码为 `0.421875`。
- **Halo2 电路与公开实例（public instances）**。可以把电路理解成针对一次执行轨迹的约束检查器。权重固定在电路里，验证方提供 14 个公开值，前 12 个是量化后的特征，最后 2 个是量化 logits。钱包特征在这个设计中公开，适合用于展示计算完整性。
- **Witness 与 proof**。Witness 类似调试器拿到的整次执行快照，包含中间计算值。证明者用快照和 proving key 算出一份密码学证明。验证方只需公开值、证明、对应的 verifying key 和公共参数，就能检查是否存在满足这些约束的轨迹。
- **SRS、验证密钥与模型身份**。把 SRS 看作多个程序可以共用的编译基础材料。EZKL 用公共 KZG ceremony 参数和本电路生成一对密钥，导出的 Solidity 验证器带有本电路的验证信息。本项目用其源码 SHA-256 标识模型版本。核对该标识时，信任起点是自己选定的验证器。
- **Calldata**。它相当于发给 EVM 的完整 RPC 请求字节串，包含函数选择器和编码后的参数。服务让 EZKL 编码，校验时用同一编码器重建字节串并逐字节比较。这样链下验过的证明和随后要发送的调用能对应起来。

## 2. 关键代码精读地图

下面两份文件共精读 66 行。按数据流跳读即可。

| 步骤 | 代码位置 | 这一段要核对的关系 |
| --- | --- | --- |
| 1 | [setup_ezkl.py 第 78–93 行](../zkml-service/src/setup_ezkl.py#L78) | 固定权重并公开输入输出，用训练分区样本和边界输入校准。四位 base-256 分解缩小范围表。本次在 2,746 行模型计算的基础上选出 `logrows=12`，可用行空间为 4,096，再用同一设置编译。 |
| 2 | [setup_ezkl.py 第 94–98 行](../zkml-service/src/setup_ezkl.py#L94) | 根据校准结果选择并核对 SRS，用刚编译的电路生成 VK、PK，随后用一条样本进入真实证明路径。 |
| 3 | [ezkl_utils.py 第 52–69 行](../zkml-service/src/ezkl_utils.py#L52) | 把请求写成单批次输入，`gen_witness` 计算中间值，`prove` 读入 witness、编译电路、PK 与 SRS。计时从 witness 写完开始，到 prover 返回结束。验证调用使用本代 VK，编码函数读取 SDK 导出的二进制文件。 |
| 4 | [setup_ezkl.py 第 99–106 行](../zkml-service/src/setup_ezkl.py#L99) | 让原生验证器先验这份 proof，再从刚验过的证明文件取出唯一一列公开实例。验证失败会中断构建，此时服务仍可读取上一次完整发布的产物。 |
| 5 | [ezkl_utils.py 第 72–85 行](../zkml-service/src/ezkl_utils.py#L72) | 用设置中的输入尺度重新量化请求，和前 12 个公开实例逐项比较。用输出尺度解码最后两个域元素，对 logits 做稳定 softmax，再据此返回类别和概率。 |
| 6 | [setup_ezkl.py 第 107–111 行](../zkml-service/src/setup_ezkl.py#L107) | 同一份 VK 与设置交给 `create_evm_verifier`，同一份 proof 交给 `encode_evm_calldata`。之后脚本才发布完整目录和合约。 |

## 3. 10 分钟动手实验（Break-It Labs）

先按仓库[开发指南](../docs/DEVELOPER_GUIDE.md#verify-phase-2)训练并执行一次 setup，再在 `zkml-service/` 运行以下命令。两项实验都使用本机真实证明。

**实验一：让一个字节推翻整份证明。** 运行后观察原生错误，再打开测试看它改动的位置。测试先在独立临时目录生成并验证原证明，再对 JSON 中最后一个证明字节做 `^ 1`，断言文件长度相同、文件和解码后的证明都恰好差一个字节。公开实例保持相同，随后再用原 VK 验证。

```sh
uv run pytest -q -s tests/test_zkml_pipeline.py::test_native_proof_and_one_byte_mutation
```

本次实跑输出包含以下两行。末尾的耗时随机器负载变化。

```text
EZKL rejection: Failed to run verify: [halo2] Multi-opening proof was invalid
native valid=True, changed JSON bytes=1, changed proof bytes=1, rejected=True, prove=4123.8 ms
```

**实验二：改变输入，找出证明能分辨的最小单位。** 以下测试先为首项特征 `0.42` 生成一次证明，再保持 proof、预测和 calldata 完全相同，把请求的首项依次改成当前量化格的中心和下一格的中心。

```sh
uv run pytest -q -s tests/test_zkml_pipeline.py::test_quantized_input_binding
```

```text
same proof, feature[0]=0.421875, verified=True
same proof, feature[0]=0.42578125, verified=False
```

第一项仍映射到整数 108，第二项映射到 109。验证接口把请求和电路公开输入绑定到同一量化单位，因此能辨别后一次改动。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **用户怎样确认返回的风险等级出自指定模型？** 固定权重参与密钥生成，本地验证器绑定本电路。先验 proof 并核对请求的 12 个量化特征，再从两个已验证的 logits 重算类别和概率。模型预测质量则要用带标签的独立数据评估，本阶段的准确率和 AUC 来自合成留出集。
2. **同一条请求为什么可以收到内容不同的有效 proof？** 证明生成会使用随机性。验证者检查密码学约束、公开实例和本地模型身份。重新请求时可比较经验证的类别与公开实例，proof 字节相等不能作为重试成功的判据。
3. **链下验真后，为什么还要单独检查 calldata？能据此报 Gas 吗？** 链上执行读取的是完整调用字节。把客户端提交的字节和 SDK 对已验 proof 生成的编码比较，可以发现替换。Gas 要在 EVM 实际调用时计量，这一步在 Phase 3。

想核对 Python 参数，可查 [EZKL 23.0.5 Python 绑定](https://pythonbindings.ezkl.xyz/en/stable/)。想看 Rust 如何把同一份 proof 与公开实例编码为调用数据，可读 [v23.0.5 的 encode_evm_calldata](https://github.com/zkonduit/ezkl/blob/v23.0.5/src/execute.rs#L1375-L1402)。
