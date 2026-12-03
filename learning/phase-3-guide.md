# Phase 3 学习指南 · 链上信任层

## 1. 核心概念翻译（CS 类比版）

1. **EIP-712、EIP-3009 与 relayer**。把授权想成一条签过名的 RPC 参数记录，字段包含付款方、收款方、金额、有效期和 nonce。EIP-712 的 domain 像协议命名空间，把签名绑定到链和代币合约。付款方签名但不广播。relayer 广播并支付 ETH Gas，代币从付款方扣除，直接进入签名指定的收款方。本项目只做 EOA 的 `transferWithAuthorization` 路径。
2. **Authorization nonce**。这是数据库里针对 `(付款方, nonce)` 的一次性消费表，不是 relayer 的交易序号。成功结算后，同一授权不能再扣款。余额不足触发 EVM 回滚，消费标记与余额修改都撤销。`MockUSDC` 有 6 位小数，所以 `10_000` 个最小单位等于 `0.01` 个代币。
3. **ERC-8004 风格的三个注册表**。Identity 像带反向索引的目录，ERC-721 的 `ownerOf` 表示身份控制权，已确认的 payee wallet 表示收款地址。Reputation 像按 agent 聚合的用户评分表，当前 owner 和 payee 都不能给自己评分。Validation 像 append-only 验证日志，同一个 agent、validator、requestHash 只能记一次。这是项目定义的子集，评分里的 `paymentRef` 并不是支付证明。
4. **Calldata 与 `staticcall`**。Calldata 像 ABI 定义的二进制函数请求包，前 4 字节是方法选择器。Hook 不重新拼装 EZKL 的证明字段，而是把官方编码的原始请求包交给固定验证器。`staticcall` 像给子程序一个只读执行环境。验证器可以计算并调用曲线预编译，但不能写链上状态。Hook 返回后另行写入 ValidationRegistry。
5. **Gas 与回执**。Gas 是 EVM 的资源计量单位，不是毫秒。Forge 里 `gasleft()` 前后差测的是调用验证器这一段的开销。Anvil 回执的 `gasUsed` 还覆盖交易入口与输入数据，走 Hook 时还包括记录写入。实测有效证明在 Forge 的 `staticcall` 段用 **472,173 Gas**，同一条有效路径在 Anvil 的 Hook 回执用 **634,284 Gas**。

## 2. 关键代码精读地图

| 文件与精确行号 | 数据流及设计选择 |
| --- | --- |
| [MockUSDC.sol](../contracts/src/MockUSDC.sol#L25) 第 25–39 行 | 部署先限制为 `31337`，铸币只开放给部署者的 owner 权限。名称、版本及链和地址构成签名域。余额以 `uint256` 的最小单位存储，不用浮点数。 |
| [MockUSDC.sol](../contracts/src/MockUSDC.sol#L41) 第 41–54 行 | relayer 提交签名字段。交易先检查 `validAfter < timestamp < validBefore`，再检查付款方的 nonce 有没有被消费。 |
| [MockUSDC.sol](../contracts/src/MockUSDC.sol#L56) 第 56–64 行 | 合约从收到的参数重建 EIP-712 摘要并恢复签名者。地址不一致就回滚。匹配时先标记 nonce，再发事件和移动余额。后一步出错时，这三种变化一起回滚。 |
| [ZkValidationHook.sol](../contracts/src/ZkValidationHook.sol#L24) 第 24–36 行 | 从构造起固定 verifier 和 registry。只接受 `Halo2Verifier.verifyProof` 的 selector，不把 Hook 变成任意读调用代理。 |
| [ZkValidationHook.sol](../contracts/src/ZkValidationHook.sol#L38) 第 38–45 行 | 对官方编码的 calldata 执行 `staticcall` 并计量 Gas。只有调用成功且返回严格编码的 `true` 才算验真。注册表只接受自身创建的 Hook 写入，保存 validator 的结果与 calldata 摘要，防止后来覆盖或替换证据。 |

Forge 的 ZK 用例用验证器源码 SHA-256 选中 Python setup 的对应产物，再读入那一代的 `calldata.hex`。正例用原字节，反例只翻证明区的一个比特，selector 和公开输入都不变。部署脚本则把六个合约地址和示例 provider 导出到 `contracts/deployments/local.json`。

## 3. 10 分钟动手实验（Break-It Labs）

先完成 README 的 Phase 2 产物生成与 Phase 3 依赖安装。建议在临时副本中做两次改动，保留原仓库。以下命令从原仓库根目录运行。

```sh
export PATH="$PWD/.tools/foundry:$PATH"
if [ -x "$PWD/.tools/solc/solc" ]; then export FOUNDRY_SOLC="$PWD/.tools/solc/solc"; fi
lab=$(mktemp -d)
cp -a contracts "$lab/"
mkdir "$lab/zkml-service"
cp -a zkml-service/artifacts "$lab/zkml-service/"
cd "$lab/contracts"
```

**实验 A · 过期时间的边界。** 暂存一份 `src/MockUSDC.sol` 的原件，把第 53 行的 `block.timestamp >= validBefore` 改成 `block.timestamp > validBefore`，运行 `forge test -vv --match-test testExpiredAtUpperTimeBoundary`。实测报出 `[FAIL: next call did not revert as expected] testExpiredAtUpperTimeBoundary()`。差的不是一整段时间，而是等于 `validBefore` 的那一个边界条件。恢复原文件再跑，测试应通过。

**实验 B · 负例必须真的破坏证明。** 暂存一份 `test/ZkValidationHook.t.sol` 的原件，只删第 63 行 `changed[FIRST_PROOF_BYTE] ^= 0x01;`，运行 `forge test -vv --match-test testOneByteMutationIsRejectedByVerifierAndRecordedFalse`。实测报出 `[FAIL: assertion failed] testOneByteMutationIsRejectedByVerifierAndRecordedFalse()`。这时负例实际送入了未修改的有效证明，验证器正确接受，测试的 `assertFalse` 就会失败。恢复该行后再跑，负例应通过。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么任何 relayer 都可以提交同一签名，却不能改收款方，也不能让付款方被扣两次？** 收款方在签名摘要内。改字段会改变摘要，无法恢复出原付款地址。原签名可以被提交，但成功交易原子地消费 `(付款方, nonce)`，下一次调用会被拒绝。链 ID 和代币地址在签名域里，所以不同链或代币也有不同的摘要。
2. **禁止 owner 和 payee 自评，等于评分可信了吗？** 不等于。它只拦截当前绑定的两个身份。同一个人仍可能控制其它地址，`paymentRef` 也不会自动证明付款。更强的设计要把评分资格绑定到可验证的已结算请求，并另外处理 Sybil 风险。
3. **链上 `valid=true` 能证明服务商没把别人的推理当成这一次的结果吗？** 不能直接证明。它说明固定 verifier 接受了这一组公开实例和 proof。客户端仍须核对公开量化输入和返回预测，并把请求上下文、付款与 calldata 摘要关联起来。交易回执的 `status=1` 也不能代替 `valid`，因为 Hook 可以成功地写入一条拒绝记录。

延伸阅读可对照签名时间窗口、Nonce，以及标准身份接口和本项目接口的差异。[ERC-3009 草案](https://eips.ethereum.org/EIPS/eip-3009) · [ERC-8004 草案](https://eips.ethereum.org/EIPS/eip-8004)
