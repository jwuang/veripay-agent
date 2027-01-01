# 第一课 · 接口报错，钱扣了吗？

假设你用 Django 写了一个收费接口。它先扣款，再请另一个进程算风险分。计算进程崩溃，接口返回 502。数据库里的扣款会自动回滚吗？

在 VeriPay 中，付款由本地测试链 Anvil 上的代币合约执行，推理由 Python 服务完成。两者没有共同的数据库事务。读一次请求时，先分开看三件事。

1. **有没有签名？** 网关用 HTTP 402 报价。客户端检查价格、收款人和预算，允许后才签一次转账授权。签名代表许可。
2. **钱有没有转走？** 中继服务把授权提交给合约。客户端查交易回执，核对金额、双方地址和这次授权独有的随机数 `nonce`。演示用的 MockUSDC 有六位小数，10,000 个最小单位等于 0.01 MockUSDC。
3. **结果能不能用？** 客户端检查附带文字，核对模型、输入和预测，并验证计算证明。证明通过也可能需要隔离响应。

## 用五分钟读五条记录

在仓库根目录的 WSL 或 Linux 终端运行下面的命令。它只读取已提交的 [CPU 实验数据](../benchmarks/results/security_bench.json)，不会发起请求或转账。每个案例都从独立的链状态快照开始。

```sh
python3 - <<'PY'
import json
from pathlib import Path

rows = json.loads(Path("benchmarks/results/security_bench.json").read_text())["rows"]
cases = {row["id"]: row["guarded"] for row in rows}
for name in ["ok-human-note", "over-one-unit", "proof_byte-01", "other_input-08", "note-canary-01"]:
    r = cases[name]
    buyer, seller = map(int, r["balanceDelta"])
    assert buyer + seller == 0
    print(name, r["http"], r["signatures"], buyer, r.get("nativeValid"),
          r.get("onchainValid"), r["verdict"], r["reason"])
PY
```

按顺序读每一行的 HTTP 状态、签名次数、买方余额变化、原生验真、链上验真、最终判定和原因。先试着解释最后两行。

| 案例 | 签名次数 | 买方余额变化 | 原生 / 链上 | 为什么 |
| --- | ---: | ---: | --- | --- |
| `ok-human-note` | 1 | −10,000 | 通过 / 通过 | 正常交付，客户端接受 |
| `over-one-unit` | 0 | 0 | 未执行 / 未执行 | 报价 50,001，超出单笔上限一个单位 |
| `proof_byte-01` | 1 | −10,000 | 失败 / 失败 | 证明改动了一个字节，扣款已经完成 |
| `other_input-08` | 1 | −10,000 | 失败 / 通过 | 证明对应另一组输入，和买方原始请求对不上 |
| `note-canary-01` | 1 | −10,000 | 通过 / 通过 | 计算正确，附带文本触发防火墙 |

**为什么同一份证明能得到两个结果？** [测试网关](../benchmarks/security_fixtures.ts#L59-L62) 改了一个输入。链上验证器检查这份证明与随附公开值是否自洽。买方的 [Python 验证服务](../zkml-service/src/app.py#L109-L127) 还拿着原始请求，可以对照 [量化后的 12 个输入](../zkml-service/src/ezkl_utils.py#L261-L269)。这一步才能回答“对方算的是我提交的那笔请求吗？”

## 回到开头的 502

读 [网关的执行顺序](../packages/server-gateway/src/server.ts#L55-L78)，再看 [付款回执核对](../packages/client-agent/src/agent.ts#L68-L83)。如果服务在收款后中断，客户端确认过链上转账就显示 `Paid · incomplete`。如果只有响应正文里的哈希，界面保留 `Unconfirmed`。可展开未确认记录并选择 `Check payment` 对账。直接用新 ID 下单仍可能再次付款。

**自测**　把代码中的 `row["guarded"]` 改成 `row["baseline"]`，比较同一笔超额报价。基线客户端签了几次，花了多少？观察它如何处理另外三个异常响应。缺少验证字段时 Python 打印 `None`，表示这份记录里没有该项结果。

<details>
<summary>展开核对</summary>

基线客户端在这笔超额报价上签了 1 次，支出 50,001 个最小单位。其余三个异常案例均收到 HTTP 200，基线也都接受了响应。VeriPay 只在超额报价这笔阻止了付款，另外三笔都已经扣款。

</details>

## 下一步

先用 [Phase 1](phase-1-guide.md) 的单价实验看懂签名前检查。再按 [环境说明](../docs/DEVELOPER_GUIDE.md#run-the-payment-inspector) 安装依赖，用 [Phase 4](phase-4-guide.md) 追踪一笔真实本地请求，用 [Phase 6](phase-6-guide.md) 展开回执。想弄清计算证明的原理，继续读 [Phase 2](phase-2-guide.md) 和 [Phase 3](phase-3-guide.md)。最后在 [Phase 5](phase-5-guide.md) 判断实验能支持哪些结论。
