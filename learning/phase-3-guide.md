# Phase 3 学习指南 · 链上授权与推理验真

## 1. 核心概念翻译（CS 类比版）

1. **EIP-712、EIP-3009 与 relayer**。把授权想成一条签过名的 RPC 请求。付款方签下收款人、金额、时间窗口和 nonce，签名域还包含链 ID 与代币合约地址。这个项目由普通钱包签名，另一个账户充当 relayer，广播交易并支付 ETH Gas。`MockUSDC` 有六位小数，本次收款 `10_000` 个最小单位等于 0.01 个代币。
2. **Authorization nonce**。把 `(付款方, nonce)` 当成数据库里的唯一键。合约在同一笔交易内消费 nonce 并改动余额。成功后重交同一签名会触发 `AuthorizationAlreadyUsed`。余额不足时，EVM 会把消费标记与余额变动一起回滚。
3. **ERC-8004 风格的三个注册表**。Identity 把 ERC-721 身份和已确认的收款地址关联起来。本地 Reputation 汇总实际付款方提交的评分，当前 owner 和已绑定的 payee 都不能自评。Validation 的存储键为 `(agentId, validator, requestHash)`，允许两名验证者为同一请求留下各自不可覆盖的记录。这三个合约实现了项目所需的接口子集。
4. **Halo2 的公开实例与 calldata**。可以把公开实例想成待验证函数的一组参数和结果。这里前 12 个数是量化输入，后两个是输出 logits。EZKL 把 proof 和公开实例编码成一个二进制调用包。Hook 用 `staticcall` 将原包交给固定验证器，子调用只能读状态。把第一个公开输入由 72 改成 73 后，原来的 3,072 字节证明就无法为这组参数作证。
5. **Gas 与交易回执**。`gasleft()` 的两次读数给出一个代码段的执行成本。本次 Forge 测得有效证明的验证段为 **472,173 Gas**。本地 Anvil 上包含输入、验证、写记录和发事件的完整交易用 **636,466 Gas**，从提交到读到回执用 **35.771 ms**。这些数字各来自一次观测。回执 `status=1` 表示交易执行成功，证明是否通过要读 `valid`。

## 2. 关键代码精读地图

沿一笔 `verifyAndRecord` 调用，可以从原始 calldata 追到链上记录。

| 文件与行号 | 数据怎样流动，为什么在这里检查 |
| --- | --- |
| [ZkValidationHook.sol，第 17–28 行](../contracts/src/ZkValidationHook.sol#L17) | 构造时检查 verifier 地址有代码，将 verifier 和 registry 存为 immutable。此后各次验证都使用同一个验证器。 |
| [ZkValidationHook.sol，第 30–36 行](../contracts/src/ZkValidationHook.sol#L30) | 接收 agentId、请求摘要和 EZKL 原包，先查方法选择器。截短到不足四字节或调用其他方法会直接回滚。 |
| [ZkValidationHook.sol，第 38–45 行](../contracts/src/ZkValidationHook.sol#L38) | 在 `staticcall` 前后读取 Gas。只有调用成功且恰好返回 32 字节编码的 1，才得到 `valid=true`。随后把 Hook 的直接调用者、判定、计量和原包的 Keccak-256 摘要一起交给注册表。 |
| [ValidationRegistry.sol，第 7–28 行](../contracts/src/erc8004/ValidationRegistry.sol#L7) | 三层映射用 agent、验证者和请求定位记录。`exists` 区分“尚未检查”和“已检查且失败”。两类事件分别发布结果及其验证者和证据摘要。 |
| [ValidationRegistry.sol，第 30–47 行](../contracts/src/erc8004/ValidationRegistry.sol#L30) | 注册表创建自己的 Hook。写入时核对调用者，拒绝空请求摘要，查询 agent 是否存在，检查同一键是否已写入。 |
| [ValidationRegistry.sol，第 49–52 行](../contracts/src/erc8004/ValidationRegistry.sol#L49) | 一次写入后，依次发出 `ValidationRecorded` 和 `ValidationEvidence`。订阅者在同一回执中读到验证者，据此查询对应的不可变记录，并可自行对收到的 calldata 求摘要比对。 |

`DeployLocal.s.sol` 导出的本地清单包含六个合约地址。Forge 用已导出的验证器源码 SHA-256 定位同一代 Phase 2 产物，从中读取 `calldata.hex`。这样链上正反例使用的验证器、证明和公开实例来自同一套构建。

## 3. 10 分钟动手实验（Break-It Labs）

先按[开发指南](../docs/DEVELOPER_GUIDE.md#verify-phase-2)生成 Phase 2 产物并安装 Foundry 依赖。从仓库根目录执行以下命令，两个实验都使用临时副本，只复制本次需要的 calldata。

```sh
export PATH="$PWD/.tools/foundry:$PATH"
if [ -x "$PWD/.tools/solc/solc" ]; then export FOUNDRY_SOLC="$PWD/.tools/solc/solc"; fi
lab=$(mktemp -d)
mkdir "$lab/contracts"
cp -R contracts/src contracts/test contracts/script contracts/foundry.toml "$lab/contracts/"
ln -s "$PWD/contracts/lib" "$lab/contracts/lib"
digest=$(sha256sum contracts/src/Halo2Verifier.sol | cut -d' ' -f1)
bundle=zkml-service/artifacts/by-verifier/$digest
mkdir -p "$lab/$bundle"
cp "$bundle/calldata.hex" "$lab/$bundle/"
fixture="$lab/$bundle/calldata.hex"
cd "$lab/contracts"
```

**实验 A · 同一张授权交两次，谁的余额会变？** 先预估付款方、收款方与 relayer 的代币余额，再从调用轨迹中找到首次转账的 `Transfer` 和第二次调用的 `AuthorizationAlreadyUsed`。

```sh
forge test -vvvv --match-test 'test(RelayerSettlesAndConservesExactBalances|ReplayRevertsAndDoesNotMoveBalancesAgain)'
```

实测输出 `2 tests passed, 0 failed, 0 skipped`。测试先后读 `balanceOf`，断言付款方从 100,000 降至 90,000，收款方收到 10,000，relayer 的代币余额为零。重复提交触发预期的 revert，余额只变动一次。

**实验 B · 保留证明，只换一个公开输入。** 先运行配对用例，再把临时副本里的第一个公开实例翻转一位，重跑期望验真的原始正例。

```sh
forge test -vv --match-test 'test(RealEzklCalldataRecordsSuccessAndCostsOver100kGas|UnchangedProofRejectsChangedPublicInput)'
cp "$fixture" "$fixture.original"
python3 - "$fixture" <<'PY'
from pathlib import Path
import sys

path = Path(sys.argv[1])
packet = bytearray.fromhex(path.read_text().strip()[2:])
# 第二个 ABI 参数的 offset 从 selector 后算起，数组长度占首个 32 字节。
first_instance = 4 + int.from_bytes(packet[36:68], "big") + 32
packet[first_instance + 31] ^= 1
path.write_text("0x" + packet.hex())
PY
forge test -vv --match-test testDirectVerifierAcceptsRealEzklCalldata
mv "$fixture.original" "$fixture"
forge test -vv --match-test testDirectVerifierAcceptsRealEzklCalldata
```

配对测试的两条 `staticcall` 日志分别为 **472,173 Gas** 和 **472,088 Gas**，两项皆通过。改动副本后，正例输出 `[FAIL: assertion failed] testDirectVerifierAcceptsRealEzklCalldata()`，退出 1。恢复原包后输出 `[PASS]`。全部 3,072 个 proof 字节保持一致，变化的公开输入参与 Halo2 验证，足以改变结果。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **relayer 能改收款人、提高金额，或用同一签名多扣一次吗？** 收款人和金额参与签名摘要。改动后无法恢复出原付款地址。成功结算会原子地消费 `(付款方, nonce)`。签名域里的链 ID 和代币地址还约束签名的适用范围。
2. **看到 agent 有 100 分，或看到一条成功上链的验证交易，分别可以推断什么？** 100 分是当前评分聚合，owner 和当前收款钱包受到自评限制，其他地址仍可能由同一人控制。Phase 15 起，本地 `paymentRef` 对应代币合约已记录的付款授权摘要，详见[付款评价指南](phase-15-guide.md)。验证交易成功只说明写入已完成，还要按验证者找到记录并读取 `valid`。
3. **一条 `valid=true` 记录能把模型输出绑定到某次 HTTP 请求吗？** 固定 verifier 验证了 proof 对公开输入输出的声明。`requestHash` 由调用方给出，客户端还要按电路精度核对原请求、预测和付款上下文。`ValidationEvidence` 让观察者核对具体由谁提交了哪一包字节。

可对照官方草案里的签名字段、时间窗口，以及三类注册表的职责。[ERC-3009](https://eips.ethereum.org/EIPS/eip-3009) · [ERC-8004](https://eips.ethereum.org/EIPS/eip-8004)
