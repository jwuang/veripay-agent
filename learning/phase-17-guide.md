# Phase 17 · 怎样用两分钟讲清一次付款

先看[一页英文简介](../docs/PROJECT_BRIEF.pdf)或[演示视频](../docs/media/veripay-demo.mp4)。在本机用浏览器打开 `docs/portfolio.html`，点击右上角“中文”，即可按章节跳转。演示采用英文合成旁白和中英双语字幕，录屏使用合成特征与一次性 Anvil 链。最后展示的是另一笔已确认的测试网购买。

## 1. 核心概念翻译（CS 类比版）

- **授权与结算**。签名类似发出一条带授权的写请求，结算类似数据库提交。看到签名只能说明有人批准了请求。判断是否扣款，要看代币转账和授权使用事件。
- **验真结果与业务决定**。一次函数调用可以返回成功，检查结果却是 `false`。同理，收到 HTTP 200、交易上链成功、证明有效和客户端接受响应是四个独立的判断。
- **托管与退款**。先把代币锁入合约，满足条件后再释放。退款后的净变化为零，期间仍发生了锁款和退款两笔操作，并消耗了 Gas。
- **证据范围**。一次实机录屏说明某条路径能跑通。成本结论来自配对实验。公开链回执能验证那一笔交易，无法替其他本地样本背书。

## 2. 关键代码精读地图

用 66 行代码追踪从按钮到回执的过程。

1. [main.tsx 第 150–168 行](../dashboard/src/main.tsx#L150-L168)。前端为新请求生成 UUID，提交场景名称，检查响应码与付款证据。即使请求出错，也要区分“付款已确认”和“暂时查不到付款”。
2. [DecisionTrace.tsx 第 19–38 行](../dashboard/src/DecisionTrace.tsx#L19-L38)。沿着报价、签名、结算、证明四步看状态。只要任一验证器明确拒绝，就显示无效。没有判断时显示尚无结论。证明有效仍可能因为不可信文本而拒收。
3. [main.tsx 第 38–64 行](../dashboard/src/main.tsx#L38-L64)。折叠行显示买方净支出和最终决定。展开后核对签名次数、两端验真结果、交易哈希和评价凭证。缺少结算回执时可按原请求重新对账。

## 3. 10 分钟动手实验（Break-It Labs）

**实验 A · 区分拒付和拒收。** 跳转到 00:40、00:49 和 01:21，先猜测买方余额是否变化。再从仓库根目录运行以下只读命令，读取[录制会话的六条记录](../docs/media/recorded-session.json)。

```sh
python3 - <<'PY'
import json
from pathlib import Path
data = json.loads(Path('docs/media/recorded-session.json').read_text())
assert data['chainId'] == 31337
for row in data['observations']:
    delta = int(row['buyerDelta']) if 'buyerDelta' in row else -int(row['amount'])
    print(row['scenario'], row['status'], delta)
PY
```

预期输出按 MockUSDC 最小单位计量。

```text
normal accepted -10000
overcharge blocked 0
fake_proof rejected -10000
fake_proof blocked 0
valid released -10000
mutated refunded 0
```

第三次与第四次请求都使用坏证明场景。第三次已付款，随后客户端把服务商列入本地拒绝名单。第四次在签名前停止。最后一行的零代表本金退回。

**实验 B · 检验结论是否超出了样本范围。** 打开[英文技术报告](../docs/TECHNICAL_REPORT.pdf)第 7 页，用表内成功订单的 Gas 中位数核对视频中的两次实验。旁白中的“约 18%”指早期版本。

```sh
python3 - <<'PY'
import json
from pathlib import Path
for folder in ('results-phase10', 'results-settlement'):
    d = json.loads((Path('benchmarks') / folder / 'summary.json').read_text())['economics']
    a, b = (d[k] for k in ('upfront', 'escrow'))
    print(a['failedDeliveries'], a['failureDebitMicro'], b['failureDebitMicro'])
    print(f"{b['medianGas']['valid'] / a['medianGas']['valid'] - 1:.1%}")
PY
```

两次都应得到 `30 300000 0`，对应 30 对失败订单的本金。另 10 对成功订单的 Gas 差距分别为 `17.9%` 和 `3.7%`。现版预付路径增加了付款凭证写入，预付成本升高，托管开销基本没变。两种路径包含不同的合约操作，不能把差值全部归因于某一次调用。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么拒绝伪造证明之后，账户还是少了钱？** 预付授权先完成结算，付款后的检查能阻止错误输出进入下一步，却没有撤销转账的权限。托管把放款条件交给合约执行。
2. **怎样解释 60/60 和 6/12 两个结果？** 前者是原有固定语料上完整支付流程识别的异常数，后者是中英文本复核组里单独过滤器的结果。任务和分母不同。一般化能力仍有限。
3. **哪些部分可以独立核验？** 公开链上能核对测试 USDC 转账、买方提交的证明、输入和验证记录。网关与证明服务在本地运行。公开输入会暴露量化后的特征，证明本身也不保证模型的预测质量。

下面这段英文开场约需 20 秒。

> What happens when an agent discovers an invalid proof after paying for a prediction? VeriPay-Agent tests that question with two settlement paths. In thirty paired failures, upfront buyers lost the full fee. Escrow returned the principal, with higher median gas costs on successful orders.

延伸阅读：[核对公开付款与证明](phase-16-guide.md) · [托管中断恢复](phase-12-guide.md)
