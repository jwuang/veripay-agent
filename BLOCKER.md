# GPU 证明：ICICLE 3.7.0 许可证申请超时

Phase 10 复查（2026-12-14T05:21:37+08:00）：驱动 621.14 可识别 RTX 4060 Laptop（8,188 MiB），未配置独立许可。按下列命令在 75 秒超时保护下重试一次，仍返回 `-17 / -105 / -13`，活动设备保留 CPU。未继续尝试或改动网络设置。[本机 CPU 重复试验](benchmarks/results-phase10/zkml_paired_bench.csv) 只含 CPU 数据，不能用于宣称 GPU 加速。

2026-12-09 至 10 日的 WSL2 记录。EZKL 23.0.5 GPU wheel 与 CUPTI 追踪器已构建；加载 CUDA 后端后，设备选择仍停在 CPU。当前没有 GPU 购买、配对测量或加速比。环境与文件摘要见[构建清单](benchmarks/results-gpu/hardware_and_build.json)。

## 复现与日志

在已准备好[独立 GPU 环境](docs/HANDOFF.md#启动-gpu-服务并跑通一笔购买)的机器上，从仓库根目录检查设备。该命令不会发送交易。

```sh
export ENABLE_ICICLE_GPU=true
export ICICLE_BACKEND_INSTALL_DIR="$PWD/.cache/icicle-v3.7.0-bn254"
export LD_LIBRARY_PATH="$PWD/.cache/icicle-backend/lib:$PWD/.cache/ezkl-gpu-venv/lib/python3.11/site-packages/nvidia/cuda_runtime/lib:/usr/lib/wsl/lib"
LD_PRELOAD="$PWD/.cache/icicle-backend/lib/libicicle_device.so" \
  .cache/ezkl-gpu-venv/bin/python -c 'import ezkl; print(ezkl.init_gpu_device(), ezkl.active_device())'
```

错误日志（省略主机路径、服务器地址和联系信息）：

```text
[ERROR] [CUDA] License checkout failed: Communications error with license server (-17)
Read error from network (-105)
Timeout on read() (comm: -13)Operation now in progress (errno: 115)

[ERROR] Failed to checkout license for device Device(type: CUDA, id: 0). Current device remains Device(type: CPU, id: 0)
Traceback (most recent call last):
  File "<string>", line 1, in <module>
RuntimeError: Failed to select ICICLE CUDA device 0:
```

## 已尝试及恢复条件

1. 重编译 GPU wheel，显式初始化 CUDA 并全局加载前端库，解决了动态链接错误，仍无法取得许可。
2. 使用 Halo2 提供的 ICICLE 3.7.0 预编译后端，申请许可超时。
3. 换用 ICICLE 官方同版本 CUDA 12.2 发行包，错误相同。
4. 改用独立解析的许可证服务地址，读取仍超时。
5. 检查当前代理环境下的连接，TCP 连接成功后读取超时，尚不能区分网络路径和远端服务问题。

待获得有效本地或浮动许可，或确认授权服务器可用，再按交接文档继续。先确认两个返回值均为 CUDA，再验证证明区间有真实 kernel。勿提交许可证配置和原始诊断日志。
