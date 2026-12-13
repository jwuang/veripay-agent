# Phase 6 学习指南 · 从浏览器读懂一次付款

## 1. 核心概念翻译（CS 类比版）

- **事件日志（event log）与状态快照。** 可以把 `Registered` 当成数据库的插入日志。它告诉前端哪些 agent ID 存在。钱包和评分会变化，仪表盘先读一个区块号，再用这个号查询每个 agent 的当前钱包和评分。类似用同一个数据库快照读取两张表。评价数为零显示 `Unrated`，已有评价但均分为零显示 `0 / 100`。
- **请求关联与交易回执（receipt）。** HTTP 请求 ID 像分布式追踪的 trace ID，连接 402 报价、第二次 HTTP 请求和客户端判定。一笔已付款的请求还可能有三笔不同的链上交易，分别用于结算、验证和评价。验证交易成功表示节点执行完了合约。判断模型输出是否通过，还要读注册表中保存的布尔值。
- **签名前拦截与付款后隔离。** 在本地日志中过高报价只有一次 HTTP 402，余额变化为零。收到坏证明或命中防火墙的文本时，付款已经结算。展开记录可以检查签名数、实付金额以及原生和链上的验证结果。防火墙只向界面提供命中的字段和规则名。
- **幂等广播（idempotent broadcast）。** 发送已签交易后，连接可能在回执到达前断开。部署程序先保存签名后的字节，用其哈希向链上查询。重跑时同样的字节对应同一个交易标识，已确认的步骤可以直接读回。这样可以检查恢复过程是否多部署了一个合约。

## 2. 关键代码精读地图

沿“读状态 → 执行请求 → 恢复交易”走一遍。

1. **区块 → 身份表。** 第 70–74 行复制当前会话记录并确定区块高度，限定合约地址和事件名称检索注册日志。第 75–85 行在同一高度并行读取钱包、评价数和均分，保留无评价与零分的区别。 [inspector.ts 第 70–85 行](../dashboard/server/inspector.ts#L70-L85)
2. **按钮 → 可核对的决策。** 第 122–144 行只接受四个已定义的场景，核对同一场景的请求 ID，记录实际完成的网关 HTTP 状态，并防止两个按钮同时发起交易。第 145–170 行接收正常结果或中途失败的扣款凭据。已核对链上事件的付款显示 `Paid · incomplete`，可以展开看交易哈希、金额和 Gas。缺少可信回执时显示 `Unconfirmed`，可展开记录，点击 `Check payment` 对账，直接用新 ID 下单可能再次扣款。 [inspector.ts 第 122–170 行](../dashboard/server/inspector.ts#L122-L170)
3. **签名 → 重试后的同一张回执。** 第 88–97 行先写临时文件，再用硬链接原子地确定本步骤采用哪份交易。第 98–107 行重新解析字节并校验链、签名者、金额、调用数据和目的地址。第 108–115 行按哈希查询，必要时重发原字节，然后检查回执。 [deploy_sepolia.ts 第 88–115 行](../packages/shared/deploy_sepolia.ts#L88-L115)

## 3. 10 分钟动手实验（Break-It Labs）

**实验一　越过单笔预算，再做一次对照购买。** 在仓库根目录运行下面的命令。首次安装和下载公共 SRS 的时间另计。

```sh
pnpm run dashboard:local
```

待终端输出 `VeriPay inspector listening on http://127.0.0.1:4173`，在第二个终端运行以下命令。两个请求使用同一个买方和收款方。

```sh
python3 - <<'PY'
import json
from urllib.request import Request, urlopen
origin = "http://127.0.0.1:4173"
for case in ("overcharge", "normal"):
    req = Request(origin + "/api/scenarios", data=json.dumps({"scenario": case}).encode(),
                  headers={"Origin": origin, "Content-Type": "application/json"})
    with urlopen(req, timeout=150) as response:
        row = json.load(response)
    print(row["status"], row["rule"], row["http"], row["signatures"], row["amount"])
PY
```

预期两行输出为 `blocked SINGLE_REQUEST_BUDGET_EXCEEDED [402] 0 0` 和 `accepted VERIFIED [402, 200] 1 10000`。最后一列是六位小数代币的最小单位，10,000 表示 0.01 MockUSDC。在浏览器展开同一条对照购买可以复制交易哈希。按 Ctrl-C 结束本次会话。

**实验二　故意连错链，再重复广播。** 这个命令在本机生成临时签名者，使用真实签名、Halo2 证明和 EVM 回执。

```sh
pnpm run deploy:sepolia --rehearse
```

第一项检查输出 `wrong chain rejected before signing`。脚本先把部署程序连到链 ID 31337，确认它在签名前失败。第二部分在链 ID 84532 的一次性 Anvil 上运行，读取有效证明记录后以相同签名者重试。末行出现 `retry mined zero blocks` 表示第二次执行前后的最新区块哈希相同。两段 Gas 分别来自完整交易回执和验证调用，换一份随机化证明时前者可能变化。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么记录网关和客户端两个视角？** 网关知道自己返回了 402 或 200。拒付规则来自准备签名的买方。用请求 ID 关联它们，再看余额与回执，才能区分拒绝签名、付费后拒收和服务中断。
2. **为什么同一条“交易成功”会对应坏证明？** Hook 把验证调用的真假写入注册表。成功写入 `false` 也是成功执行了一笔链上交易。验收程序读取相同区块中对应 agent、验证者、请求哈希的记录，并核对 calldata 摘要。
3. **如何说明一次本地测试网演练的结论？** 它验证重试、链 ID 检查和字节码执行。公开测试网还需要真实网络的区块和独立 RPC 确认的回执。CPU 基准和显存同理，GPU 的延迟与显存需要采集 GPU 后端的执行证据。

事件查询可对照 viem 的地址和区块参数。测试网链 ID、官方 RPC 和浏览器见 Base 网络资料。 [viem 事件查询](https://viem.sh/docs/contract/getContractEvents) · [Base 网络连接](https://docs.base.org/get-started/connect-to-base)
