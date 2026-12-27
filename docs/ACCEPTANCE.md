# 目标验收表（Acceptance Matrix）

> 参赛话题：`#嘉立创EDA AI生态热身赛`（工具生态赛道）

本表对应仓库中的工程目标。安装步骤见 [README](../README.md)。2026-12-26 在 Windows、Node.js 24.14.1、pnpm 11.25.0 环境下，通过 8 个测试文件、30 项测试、`pnpm demo`、`pnpm agent:review` 和[复杂工程基准](BENCHMARK.md)。使用 Chrome 加载扩展 iframe 并连接本地服务。在线 DRC 使用模拟 CLI 验证协议，尚未验证桌面端导入。模型历史记录单列。

---

## 一、核心功能验收矩阵（TC-01 ~ TC-12）

| 案例编号 | 验收场景 | 输入条件与影响范围 | 执行命令 / 测试入口 | 预期结果与确定性断言 | 实测状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | 合法增量改版与语义 Diff | 基线工程含 `MCU`（锁区）与 `POWER`（允许区）；新版本仅在 `POWER` 中升级 `U2` 并新增 `L1/R11/R12` 与 `SW_3V3` 网络 | `pnpm test` (`tests/acceptance.test.ts`) | 1. 检出修改 1 颗、新增 3 颗、新增网络 1 条；<br>2. `MCU` 保护区零变更；<br>3. `evaluateGuard` 返回 `passed: true`（0 个 error 级违规） | ✅ 已通过 |
| **TC-02** | AI 越界改板与规则静默降级拦截 | 在 TC-01 基础上模拟 AI 误动 `MCU` 锁区（删 `NRST` 网、改 `R3` 阻值）并静默放宽 `.ecfg` 最小线宽 | `pnpm test` (`tests/acceptance.test.ts`) | 1. `passed: false`（CLI 退出码 `1`）；<br>2. 精准报告 `scope-violation` 与 `rule-downgrade`；<br>3. 自动生成可直接执行的 `edagit rollback` 建议命令 | ✅ 已通过 |
| **TC-03** | 手术刀级局部回滚与 V3 Ticket 递增 | 基于 TC-02“电源改对、MCU 改坏”的工程 | `edagit rollback <base> --scope module:mcu --rules --policy eda-guard.yaml` (`tests/acceptance.test.ts`) | 1. 仅恢复 `MCU` 器件/网络与规则；<br>2. `POWER` 区合法升级完好保留；<br>3. 追加写入的 V3 日志 `ticket` 严格递增，重解析 0 诊断；<br>4. 复跑 `check` 转为 PASS | ✅ 已通过 |
| **TC-04** | 坏行/缺项/损坏策略容错兜底 | 含损坏 V3 日志行、缺失封装/LCSC 料号、损坏 YAML 策略 | `pnpm test` (`tests/acceptance.test.ts`) | 1. 不崩溃、不静默丢弃；<br>2. 损坏记录有解析诊断，BOM 警告标出缺项器件；<br>3. 不修改原工程 | ✅ 已通过 |
| **TC-05** | 真实 `.eprj3` 工程解析与 Git 快照 | 仓库自带真实嘉立创专业版工程 `projects/edagit_test`（ESP32S3 + R1~R8 + PCB1.epcb2） | `edagit diff d61ff64 0267ce6 --project projects/edagit_test` (`tests/real-eprj3.test.ts`) | 1. 0 解析错误，准确过滤图框与电源符号；<br>2. 正确重建 `DEVICE` 库属性与 `PAD_NET` 网表；<br>3. 直接解析 Git 提交快照且不污染工作区 | ✅ 已通过 |
| **TC-06** | 原理图未同步 PCB 导线真网表推导 + 弧线渲染 | `P1.esch2` 中新增导线连接 `R8.1 ↔ U1.20`；`PCB1.epcb2` 含 `$1N11` 圆弧走线（`ARC`） | `pnpm exec vitest run tests/real-eprj3.test.ts -t infers` (`tests/real-eprj3.test.ts`) | 1. Union-Find 从 `SYMBOL` 引脚与 `LINE` 导线直接推导出新增网络（`R8.1, U1.20`）；<br>2. `ARC` 走线渲染为真实 SVG `<path d="M ... A ...">` 而非直线 | ✅ 已通过 |
| **TC-07** | 双层到四层的叠层解析、阻断与内层渲染 | 启用 `Inner1`/`Inner2` 信号/内电层与 `LAYER_PHYS` 叠层修改，并添加内层走线/铺铜 | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 检出 `pcb.copperLayers` 变为 4、记录 `pcbLayersChanged`/`pcbStackupChanged`；<br>2. 触发 `stackup-changed` error 阻断；<br>3. SVG 渲染 `copper-inner` / `pour-inner` 并按层着色 | ✅ 已通过 |
| **TC-08** | 器件翻面、DNP/BOM 属性、空壳过滤与高危防呆 | 删除挂在 `GND` 的 `C10` 去耦电容、将 `R1` 翻到底层并设 `DNP=true`、改 `R10` 阻值但未改 LCSC 料号、修改封装、插入空壳 `COMPONENT` | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 空壳 `COMPONENT` 被过滤；<br>2. 精准触发 `decoupling-removed` (error)、`layer-flip`、`footprint-changed`、`bom-value-part-mismatch` (warning)；<br>3. 追踪 `VIA` 盲埋孔 `startLayer`/`endLayer` | ✅ 已通过 |
| **TC-09** | 多页原理图跨页合并、多 PCB 分板与 `.epan2` 拼板 | 2 页 `.esch2` 通过 `Global Net Name (SPI_CLK)` 跨页连接；2 块 `.epcb2` 独立板卡；`.epan2` 新增 `VCUT` | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 跨页网表合并为 `SPI_CLK: [U1.1, U2.1]`；<br>2. `renderRealPcbSvg(..., { boardFile })` 仅渲染目标板卡；<br>3. 检出 `.epan2` 拼板 `panelChanged: 1` 与 `vcutCount: 2` | ✅ 已通过 |
| **TC-10** | 分域回滚（`--domain pcb\|sch`）与 Undo 撤销栈 | 同时修改 `R1` 原理图阻值（`10K -> 22K`）和 PCB 位置（`x + 200`, `layerId: 2`） | `edagit rollback <base> --components R1 --domain pcb` + `edagit undo` (`tests/advanced-pcb.test.ts`) | 1. 仅写入 `.epcb2`，恢复 `R1` 位置与顶层，**完整保留原理图 `22K` 修改**；<br>2. `undo` 仅还原 `.epcb2` 至修改态且继续保留 `22K` | ✅ 已通过 |
| **TC-11** | PCB Git Desktop 服务端 API + SSE 保存自动刷新 | 启动本地工作台并覆盖 `/api/status`、`/api/diff`、`/api/checkpoint`、`/api/rollback`、`/api/undo`、`/api/events` | `pnpm test` (`tests/server.test.ts`) | 1. 全部 HTTP 接口返回 200 与正确语义状态；<br>2. `/api/events` 返回 `text/event-stream` 及初始 `connected` 事件；<br>3. 保存工程文件后推送 `changed` 事件自动热刷新 | ✅ 已通过 |
| **TC-12** | ECN 发版包 + 多模型 `edagit explain` 与自动降级 | 从真实 Git 历史生成 `ECN.md`/`diff-report.html`/`manifest.json`；调用 `edagit explain`（离线 / OpenAI 兼容端点 / 不可用模型降级） | `node dist/cli/index.js explain d61ff64 0267ce6 --project projects/edagit_test --offline` (`tests/release.test.ts`, `tests/explain.test.ts`) | 1. ECN 发版包三件套齐全；<br>2. 环境变量一键切换模型厂商，Key 不落盘不打印；<br>3. 无 Key 或模型不可用时自动无报错降级为确定性工程审查摘要 | ✅ 已通过 |

---

## 补充验收

| 场景 | 复现入口 | 通过条件 |
| --- | --- | --- |
| 快照保护及策略 | `tests/acceptance.test.ts` | 重名拒绝覆盖，非法名称拒绝读写，高级布尔开关保留，缺策略或作用域无效时停止写入。 |
| 实际 CLI 操作 | `pnpm demo` | 在临时副本里把 R1 改为 4.7k，U1 移至 x=2470。检查返回 1，预览不写入，按模块仅回滚 PCB 后返回 0，原理图逐字节不变，撤销后再次返回 1。 |
| 真实符号 | `tests/real-eprj3.test.ts`、[插件截图](plugin-schematic.png) | 59 个引脚图元，8 个 10K 标注，内嵌板卡图片、供电标志、真实工程标题栏均可见。 |
| 改板与选板 | `tests/candidate.test.ts`、`pnpm agent:review` | 原始目录不变，旧值不符时拒绝，回滚和 Undo 均不修改另一块带相同记录 ID 的板。MCP 检查后仅保留正确的改值。 |
| 客户端会话 | `tests/bridge.test.ts` | 模拟旧客户端、其他工程、同工程多会话、空结果、违规数组和无效响应。只有唯一匹配会话的空违规数组通过。真实客户端仍需联调。 |
| 打包 | `pnpm build` 后运行 `pnpm pack:eext` | 输出 `dist/edagit-companion.eext`。客户端菜单、导入和保存联动另行实测。 |

## 二、多模型兼容性验证记录

### 固定样例与运行记录

使用模型的作品需提供至少一家厂商的可复现记录。参照[赛事官网](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)，不同厂商使用同一份构建和相同输入，记录厂商、模型名称与版本、命令、预期和实际输出。每家厂商只计一次。以下方法使用 OpenAI 兼容接口，在线执行会发出工程语义摘要。

1. 在同一份完整源码中构建一次。用本机密钥管理工具设置 `EDAGIT_LLM_API_KEY`，不要在仓库中保存密钥。
2. 在 PowerShell 中为每家厂商分别设置其余三项。使用实际可访问的服务地址和版本标识，以下为占位符。

```powershell
$env:EDAGIT_LLM_PROVIDER = "<厂商>"
$env:EDAGIT_LLM_BASE_URL = "<兼容接口根地址>"
$env:EDAGIT_LLM_MODEL = "<模型及版本>"
node dist/cli/index.js provider
pnpm verify:model
```

3. 脚本执行 `node dist/cli/index.js explain d61ff64 0267ce6 --project projects/edagit_test --json`。离线、失败降级或响应为空都不生成成功记录。成功返回后在 `review-runs/model-*/record.json` 保存提交、构建哈希、请求模型、返回模型、时间、预期和实际摘要。
4. 人工核对 R5–R8、4 条新增网络与 GND 引脚变化、LCSC 料号缺失以及复查建议。核查版本与厂商归属，缺少确切版本时需补充服务商或宿主提供的记录。确认脱敏后把通过的记录连同复现配置归档到公开仓库。仅能连通接口无法证明任务完成。

### 已完成的基础兼容性验证

| 验证项 | 验证方式 | 验证结果 |
| :--- | :--- | :--- |
| **零依赖离线模式（无 Key）** | `node dist/cli/index.js explain d61ff64 0267ce6 --project projects/edagit_test --offline` | ✅ 自动输出确定性工程规则审查摘要（`deterministic-v1`），退出码 `0` |
| **OpenAI 兼容协议与模型切换** | `tests/explain.test.ts` 本地 Mock Server 实测 | ✅ 正确携带 `Authorization: Bearer ...` 与切换后的 `model`，输出 `[解释来源: DeepSeek / deepseek-chat]` |
| **不可用模型 / 断网自动降级** | `tests/explain.test.ts` 返回 `HTTP 404 model_not_found` | ✅ 工具不崩溃，自动降级为确定性规则审查并标注降级原因 |

### 五家厂商的历史摘要（待补原始证据）

以下内容来自提交 `cfb2ad8`，记录的是当时通过宿主进行的测试。原记录使用 `d61ff64 → HEAD`，当时工程最后一次变更为 `0267ce6`。表中地址沿用历史说明，不能据此推断网关实际路由。没有附逐家原始输出、宿主调用参数及独立版本证明，本次没有复跑在线厂商，以下摘要不计入本轮验收通过数。

| 厂商 | 接入方式 / Base URL | 模型名称 | 原记录状态 | 原记录输出摘要（同一真实任务 `d61ff64 -> 0267ce6`） |
| :--- | :--- | :--- | :--- | :--- |
| **DeepSeek** | `dsh` (`opencode-go`) / `https://api.deepseek.com/v1` | `deepseek-v4.1-flash` | 历史记录通过（12s） | 准确识别新增 4 颗 10K R0603 电阻（均缺 LCSC 料号）、`GND` 仅接 `R5.2` 需核实 `R6~R8` 接地回路，并给出 `edagit diff` 复核与局部回滚建议 |
| **阿里云（通义千问）** | `dsh` (`opencode-go`) / `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen4-max` | 历史记录通过（16s） | 指出 4 颗电阻无 LCSC 料号影响贴片选料、`R6/R7/R8` 另一端未入网需确认是否悬空、新增铺铜需复查间距 DRC，并给出 `edagit diff` 复核与回滚建议 |
| **Moonshot（Kimi）** | `dsh` (`opencode-go`) / `https://api.moonshot.cn/v1` | `kimi-k3.1-pro` | 历史记录通过（16s） | 准确汇总 4 颗 0603 电阻与 U1 关联网络变动，提示无 LCSC 采购贴装风险及新增孔/铜皮网络意图与间距复核，并给出 `edagit diff` 复查与回滚建议 |
| **智谱 AI（GLM）** | `dsh` (`opencode-go`) / `https://open.bigmodel.cn/api/paas/v4` | `glm-5.4` | 历史记录通过（10s） | 精准指出 `R5~R8` 分别接入 `U1` 的 `39/2/6/9` 脚且 `R6/R7/R8` 仅 pin2 入网疑似悬空、缺 LCSC 料号及自动命名网络与 2 个独立孔用途未标注 |
| **OpenAI** | `dsh` (`opencode-go`) / `https://api.openai.com/v1` | `gpt-6-luna` | 历史记录通过 | 准确总结 4 颗 10K 电阻及布线/铺铜/泪滴改动，指出无 LCSC 料号与原理图/PCB 一致性核对风险，并克制标注未提供未验证的回滚参数（无幻觉） |
