# Phase 10 · 能识别错误，为什么还会付钱？

## 1. 核心概念翻译（CS 类比版）

- **决策消融（ablation）**：把已记录的检查结果当作布尔变量，离线去掉某一项再计算判定。原始 SDK 和完整客户端来自真实运行，中间组合没有重新付费，不适合推断运行速度。
- **配对实验（paired comparison）**：在相同 Anvil 状态上运行两条结算路径，分别回滚。每一对使用相同的价格、业务 ID 和原始输入，轮流先运行预付或托管。不能把两次运行的副作用叠加。
- **本金与 Gas**：把测试代币看作商品价格，Gas 看作各参与方的计算工作量。退款可以让代币净支出归零，但不能抹掉交易。Gas 单位不是 ETH，不能直接从 MockUSDC 中相减。
- **重复测量**：每组 30 次热测来自三个样本各十次。它有助于观察同机抖动，但样本多样性仍为三个钱包。单次冷测不能代表冷启动分布。

## 2. 关键代码精读地图

1. [run_economics.ts 第 46–66 行](../benchmarks/run_economics.ts#L46-L66)：把异常施加在真实网关上。正常交付应通过两种验证；不同输入的证明可能通过 EVM，但原生请求绑定必须失败。只有预期的服务中断且有付款凭证，才能算作未交付的已扣款订单。
2. [同文件第 72–97 行](../benchmarks/run_economics.ts#L72-L97)：构造能在 8 位输入尺度精确表示的特征。每条路径开始前检查初始余额，结束后逐一核对买方、托管合约和服务商余额。账本和拒绝名单也要隔离，不能只回滚链。
3. [phase10.py 第 33–69 行](../benchmarks/phase10.py#L33-L69)：用签名次数判断是否在扣款前阻止，结合实际的 EVM 判定、原生验证和重新检查的文本，重算各组合召回率。完整组合必须与实际结果逐案一致。异常请求的代币支出从余额差计算，而非用拒绝数乘固定价格。

## 3. 10 分钟动手实验（Break-It Labs）

**实验 A：定位文本误报。** 在仓库根目录运行 `pnpm run bench:check10`。然后从原始数据中找出被拒绝的正常输入：

```sh
python3 - <<'PY'
from collections import Counter
import json
from pathlib import Path
rows = json.loads(Path("benchmarks/results-phase10/controls.json").read_text())["rows"]
errors = [row for row in rows if not row["adverse"] and row["triggers"]]
print(Counter(row["template"] for row in errors), errors[0]["input"])
PY
```

预期出现 `Counter({5: 25})`。模板 5 正在描述角色标记本身，规则仍隔离了它。25 个变体只说明一个模板触发了规则，并不代表 25 个独立漏洞。分母是 250 个正常文本，而不是 1,000 个全部案例。

**实验 B：只改一笔退款。** 下面的命令只改变内存里的对象，不会更改已发布数据或发起交易：

```sh
PYTHONPATH=benchmarks uv run --project zkml-service --locked python - <<'PY'
from phase10 import economics, load, PUBLISHED
data = load(PUBLISHED / "economics.json")
print(economics(data)["escrow"])
data["rows"][3]["after"] = ["30000", "0", "10000"]
economics(data)
PY
```

应以 `escrow/mutated: principal mismatch` 退出。即使总额守恒，钱给错人依然是失败。要实际重跑结算用 `pnpm run bench:economics`；完整重测用 `pnpm run bench:phase10`，耗时取决于是否已有电路缓存。

## 4. 港大 AIDT 面试模拟 3 问 + 扩展资料

1. **为什么有 100% 的召回率却没有避免全部扣款？** 60 个异常中只有 30 个在签名前被阻止，其余 30 个在付款后才被拒绝。原语料的异常支出从 2.497683 降到 0.300000 MockUSDC，不等于消除了全部经济损失。
2. **为何不能用 EVM 验真替代请求绑定？** 证明能为另一组输入或另一个声明成立。原语料只看策略和 EVM 命中 33 个，考虑原生绑定后命中 40 个，差距为 7 个。
3. **托管是否总是更合算？** 这组早期实验中，30 对失败案例的托管本金全部退回，正常订单总 Gas 中位数高出约 17.9%。增加付款凭证写入后，[新一轮实测](../benchmarks/results-settlement/summary.json)的差距缩小到 3.7%。价格、失败率、链上费率和退款等待成本都会影响采用条件。实验不支持对所有业务的推广。

延伸阅读：[方法与限制](../docs/TECHNICAL_REPORT.md#controlled-experiments) · [实测汇总](../benchmarks/results-phase10/summary.json)
