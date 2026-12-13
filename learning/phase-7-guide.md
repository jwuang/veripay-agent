# Phase 7：如何独立核实一次公开链证明

## 1. 核心概念翻译（CS 类比版）

- **测试网（testnet）**像共享的预发布环境。Anvil 停机后一次性链消失；Base Sepolia 上的交易可由他人查询。测试币支付 Gas，本阶段没有买卖 USDC。
- **回执（receipt）**像一次任务的退出状态。交易成功只表示执行没有回滚；合约可能正常记录一个失败的证明，所以还要看 `valid`。
- **事件与状态（logs / state）**分别像追加日志和按键查询的数据库。核对代理编号、验证者、请求摘要，才能确定读到的是这笔交易的结果。
- **承诺（commitment）**像文件校验值。这里使用 SHA-256 标识验证器源码，用 Keccak-256 标识本次提交的完整 EZKL calldata。两者绑定不同对象。

## 2. 关键代码精读地图

从[公开部署清单](../contracts/deployments/base-sepolia.json)沿着两笔交易读：

1. [部署器第 124–144 行](../packages/shared/deploy_sepolia.ts#L124-L144)：部署身份、信誉、验证器和验证注册表。注册表构造时创建 Hook。把注册事件返回的代理编号与证明数据一起交给 Hook，再按回执区块读回结果。部署器用数据摘要作为这次测试的请求标识。
2. [复核器第 28–48 行](../packages/shared/src/verifySepolia.ts#L28-L48)：核对本地源码指纹，读取官方 RPC 的链 ID、部署回执、验证回执和交易输入。解码调用参数并重新计算摘要。交易目标必须是清单中的 Hook。
3. [复核器第 49–69 行](../packages/shared/src/verifySepolia.ts#L49-L69)：只解析验证注册表发出的事件，核对判定、Gas、验证者和摘要；再检查 Hook 的验证器地址和注册表的当前状态。这个只读检查不重新训练模型或编译合约。

## 3. 10 分钟动手实验（Break-It Labs）

**实验一：不带私钥查回执。** 在已安装 JS 依赖的仓库运行 `pnpm run verify:sepolia`，不需要 Python、Foundry、签名者或测试 ETH。对照[验证交易](https://sepolia.basescan.org/tx/0xa6a34164ba50de050e27d560168abb9bc0ec252d7ca01ffc64462a31f44ce22e)，应得到：

```text
Base Sepolia 84532: block 71279248, agent 1, valid=true
Gas: 636478 receipt, 480270 verifier. Read-only verification passed.
```

再打开[部署交易](https://sepolia.basescan.org/tx/0xcfc1d27183138aedeffb21ed8308c35b8b10e2996eed0cfbe4392df21fa1c06c)，核对创建地址与清单的 `halo2Verifier`。不要把部署费用计入单次证明验真的 Gas。

**实验二：改变公开输入。** 在已完成本地安装和模型生成的机器上执行：

```sh
(cd contracts && ../.tools/foundry/forge test --offline --use ../.tools/solc/solc --match-test testUnchangedProofRejectsChangedPublicInput -vv)
```

应看到 `[PASS]`，表示验证器拒绝了公开输入被改变、证明未改变的请求。这里只用本地 EVM，不会向测试网广播错误数据。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么不只核对链 ID？** 配置的节点可能接错网络。部署前还在官方节点已最终确认的高度比对区块哈希；这样无需读取已被裁剪的第 0 块。信任前提是官方 RPC 正确。
2. **636,478 与 480,270 Gas 为什么不同？** 前者是整笔交易的回执，后者是 Hook 在调用验证器前后测量的差值。整笔还包括交易数据、写入状态和日志等成本。
3. **这笔交易证明了什么？** 链上合约接受了指定电路和公开输入对应的证明，注册表可查。它没有证明模型有足够预测能力、数据保密或购买方已经付钱。

延伸阅读：[Base 网络参数](https://docs.base.org/get-started/connect-to-base) · [本项目的验证记录合约](../contracts/src/erc8004/ValidationRegistry.sol)
