# 目标验收表（Acceptance Matrix）

> 参赛话题：`#嘉立创EDA AI生态热身赛`（工具生态赛道）

本表用于明确 `edagit` 在正常增量改版、AI 越权拦截、高级多层板/规则解析、分域手术刀回滚、客户端内嵌工作台联动与多模型审查解释等全场景下的**预期操作、影响范围与确定性验收标准**。所有案例均已覆盖自动化测试（`pnpm test`），评审者可在无客户端、无网络环境下直接一键复现。

---

## 一、核心功能验收矩阵（TC-01 ~ TC-12）

| 案例编号 | 验收场景 | 输入条件与影响范围 | 执行命令 / 测试入口 | 预期结果与确定性断言 | 实测状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | 合法增量改版与语义 Diff | 基线工程含 `MCU`（锁区）与 `POWER`（允许区）；新版本仅在 `POWER` 中升级 `U2` 并新增 `L1/R11/R12` 与 `SW_3V3` 网络 | `pnpm test` (`tests/acceptance.test.ts`) | 1. 检出修改 1 颗、新增 3 颗、新增网络 1 条；<br>2. `MCU` 保护区零变更；<br>3. `evaluateGuard` 返回 `passed: true`（0 个 error 级违规） | ✅ 已通过 |
| **TC-02** | AI 越界改板与规则静默降级拦截 | 在 TC-01 基础上模拟 AI 误动 `MCU` 锁区（删 `NRST` 网、改 `R3` 阻值）并静默放宽 `.ecfg` 最小线宽 | `pnpm test` (`tests/acceptance.test.ts`) | 1. `passed: false`（CLI 退出码 `1`）；<br>2. 精准报告 `scope-violation` 与 `rule-downgrade`；<br>3. 自动生成可直接执行的 `edagit rollback` 建议命令 | ✅ 已通过 |
| **TC-03** | 手术刀级局部回滚与 V3 Ticket 递增 | 基于 TC-02“电源改对、MCU 改坏”的工程 | `edagit rollback <base> --scope module:mcu --rules` (`tests/acceptance.test.ts`) | 1. 仅恢复 `MCU` 器件/网络与规则；<br>2. `POWER` 区合法升级完好保留；<br>3. 追加写入的 V3 日志 `ticket` 严格递增，重解析 0 诊断；<br>4. 复跑 `check` 转为 PASS | ✅ 已通过 |
| **TC-04** | 坏行/缺项/损坏策略容错兜底 | 含损坏 V3 日志行、缺失封装/LCSC 料号、损坏 YAML 策略 | `pnpm test` (`tests/acceptance.test.ts`) | 1. 不崩溃、不静默丢弃；<br>2. 在 `diagnostics` / `bom-hygiene` 中清晰指出文件与行号；<br>3. 不修改原工程 | ✅ 已通过 |
| **TC-05** | 真实 1MB+ `.eprj3` 工程解析与 Git 快照 | 仓库自带真实嘉立创专业版工程 `projects/edagit_test`（ESP32S3 + R1~R8 + PCB1.epcb2） | `edagit diff d61ff64 HEAD --project projects/edagit_test` (`tests/real-eprj3.test.ts`) | 1. 0 解析错误，准确过滤图框与电源符号；<br>2. 正确重建 `DEVICE` 库属性与 `PAD_NET` 网表；<br>3. 直接解析 Git 提交快照且不污染工作区 | ✅ 已通过 |
| **TC-06** | 原理图未同步 PCB 导线真网表推导 + 弧线渲染 | `P1.esch2` 中新增导线连接 `R8.1 ↔ U1.20`；`PCB1.epcb2` 含 `$1N11` 圆弧走线（`ARC`） | `edagit diff HEAD projects/edagit_test --project projects/edagit_test --html demo-diff.html` (`tests/real-eprj3.test.ts`) | 1. Union-Find 从 `SYMBOL` 引脚与 `LINE` 导线直接推导出新增网络（`R8.1, U1.20`）；<br>2. `ARC` 走线渲染为真实 SVG `<path d="M ... A ...">` 而非直线 | ✅ 已通过 |
| **TC-07** | 4/6/8 层板叠层解析、阻断与内层渲染 | 启用 `Inner1`/`Inner2` 信号/内电层与 `LAYER_PHYS` 叠层修改，并添加内层走线/铺铜 | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 检出 `pcb.copperLayers` 变为 4、记录 `pcbLayersChanged`/`pcbStackupChanged`；<br>2. 触发 `stackup-changed` error 阻断；<br>3. SVG 渲染 `copper-inner` / `pour-inner` 并按层着色 | ✅ 已通过 |
| **TC-08** | 器件翻面、DNP/BOM 属性、空壳过滤与高危防呆 | 删除挂在 `GND` 的 `C10` 去耦电容、将 `R1` 翻到底层并设 `DNP=true`、改 `R10` 阻值但未改 LCSC 料号、修改封装、插入空壳 `COMPONENT` | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 空壳 `COMPONENT` 被过滤；<br>2. 精准触发 `decoupling-removed` (error)、`layer-flip`、`footprint-changed`、`bom-value-part-mismatch` (warning)；<br>3. 追踪 `VIA` 盲埋孔 `startLayer`/`endLayer` | ✅ 已通过 |
| **TC-09** | 多页原理图跨页合并、多 PCB 分板与 `.epan2` 拼板 | 2 页 `.esch2` 通过 `Global Net Name (SPI_CLK)` 跨页连接；2 块 `.epcb2` 独立板卡；`.epan2` 新增 `VCUT` | `pnpm test` (`tests/advanced-pcb.test.ts`) | 1. 跨页网表合并为 `SPI_CLK: [U1.1, U2.1]`；<br>2. `renderRealPcbSvg(..., { boardFile })` 仅渲染目标板卡；<br>3. 检出 `.epan2` 拼板 `panelChanged: 1` 与 `vcutCount: 2` | ✅ 已通过 |
| **TC-10** | 分域回滚（`--domain pcb\|sch`）与 Undo 撤销栈 | 同时修改 `R1` 原理图阻值（`10K -> 22K`）和 PCB 位置（`x + 200`, `layerId: 2`） | `edagit rollback <base> --components R1 --domain pcb` + `edagit undo` (`tests/advanced-pcb.test.ts`) | 1. 仅写入 `.epcb2`，恢复 `R1` 位置与顶层，**完整保留原理图 `22K` 修改**；<br>2. `undo` 仅还原 `.epcb2` 至修改态且继续保留 `22K` | ✅ 已通过 |
| **TC-11** | PCB Git Desktop 服务端 API + SSE 保存自动刷新 | 启动本地工作台并覆盖 `/api/status`、`/api/diff`、`/api/checkpoint`、`/api/rollback`、`/api/undo`、`/api/events` | `pnpm test` (`tests/server.test.ts`) | 1. 全部 HTTP 接口返回 200 与正确语义状态；<br>2. `/api/events` 返回 `text/event-stream` 及初始 `connected` 事件；<br>3. 保存工程文件后推送 `changed` 事件自动热刷新 | ✅ 已通过 |
| **TC-12** | ECN 发版包 + 多模型 `edagit explain` 与自动降级 | 从真实 Git 历史生成 `ECN.md`/`diff-report.html`/`manifest.json`；调用 `edagit explain`（离线 / OpenAI 兼容端点 / 不可用模型降级） | `edagit explain HEAD projects/edagit_test --project projects/edagit_test --offline` (`tests/release.test.ts`, `tests/explain.test.ts`) | 1. ECN 发版包三件套齐全；<br>2. 环境变量一键切换模型厂商，Key 不落盘不打印；<br>3. 无 Key 或模型不可用时自动无报错降级为确定性工程审查摘要 | ✅ 已通过 |

---

## 二、多模型兼容性验证记录（按赛事评分说明准备）

`edagit explain` 与 MCP 工具 `eda_explain_diff` 采用标准 OpenAI 兼容协议（零第三方 SDK 依赖，仅使用 Node 原生 `fetch`），**只从环境变量读取配置，绝不将 API Key 写入磁盘、Git 仓库或日志**：

```powershell
# 通用环境变量（切换厂商无需修改任何代码）
$env:EDAGIT_LLM_API_KEY  = "<你的 API Key>"
$env:EDAGIT_LLM_BASE_URL = "<厂商 OpenAI 兼容 Base URL>"
$env:EDAGIT_LLM_MODEL    = "<模型名称>"
$env:EDAGIT_LLM_PROVIDER = "<厂商显示名（可选）>"

# 查看当前接入状态（绝不打印 Key）
edagit provider

# 对同一真实工程变更执行审查解释
edagit explain d61ff64 HEAD --project projects/edagit_test
```

### 已完成的基础兼容性验证

| 验证项 | 验证方式 | 验证结果 |
| :--- | :--- | :--- |
| **零依赖离线模式（无 Key）** | `edagit explain HEAD projects/edagit_test --project projects/edagit_test --offline` | ✅ 自动输出确定性工程规则审查摘要（`deterministic-v1`），退出码 `0` |
| **OpenAI 兼容协议与模型切换** | `tests/explain.test.ts` 本地 Mock Server 实测 | ✅ 正确携带 `Authorization: Bearer ...` 与切换后的 `model`，输出 `[解释来源: DeepSeek / deepseek-chat]` |
| **不可用模型 / 断网自动降级** | `tests/explain.test.ts` 返回 `HTTP 404 model_not_found` | ✅ 工具不崩溃，自动降级为确定性规则审查并标注降级原因 |

### 在线商用模型实测记录表（待填写真机 Key 实测输出）

> 以下为同一标准任务 `edagit explain d61ff64 HEAD --project projects/edagit_test` 在各主流模型厂商下的实测模板，填入对应环境变量 Key 运行后将实测结果归档于此：

| 厂商 | 接入方式 / Base URL | 模型名称 | 运行状态 | 实测输出摘要（同一真实任务 `d61ff64 -> HEAD`） |
| :--- | :--- | :--- | :--- | :--- |
| **DeepSeek** | DeepSeek Harness (`dsh`) / `https://api.deepseek.com/v1` | `deepseek-v4.1-flash` | ✅ **实测通过**（12s） | 准确识别新增 4 颗 10K R0603 电阻（均缺 LCSC 料号）、`GND` 仅接 `R5.2` 需核实 `R6~R8` 接地回路，并给出 `edagit diff` 复核与局部回滚建议 |
| **阿里云百炼（通义千问）** | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` / `qwen4-max` | ⏳ 待实测 | — |
| **火山引擎方舟（豆包）** | `https://ark.cn-beijing.volces.com/api/v3` | `<endpoint-id / doubao>` | ⏳ 待实测 | — |
| **Moonshot（Kimi）** | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` / `kimi-k3.1-pro` | ⏳ 待实测 | — |
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini` | ⏳ 待实测 | — |
