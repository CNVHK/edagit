# 目标验收表（Acceptance Matrix）

本表用于明确 `edagit` 在各类正常、越界、局部回滚与异常工程输入下的**能力边界、影响范围与确定性验收标准**，所有案例均配套自动化测试（`pnpm test`）一键复现。

| 案例编号 | 案例名称 | 输入条件说明（`.eprj3` 样例） | 执行指令 / 操作 | 预期验收结果（确定性断言） | 实际验收状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TC-01** | 合法增量改版与语义 Diff | 基线工程含 `MCU`（保护区）与 `POWER`（允许区）两个模块；新版本仅在 `POWER` 中将 `U2(AMS1117)` 替换为 `U2(SY8089)` 并新增外围电感 `L1` 与电阻 `R11/R12` | `edagit diff base target --json` & `edagit check` | 1. 准确输出器件替换 1 处、新增 3 处；<br>2. 准确识别 `POWER` 网络拓扑变更；<br>3. `MCU` 保护区零变更；<br>4. `edagit check` 返回退出码 `0`（PASS） | [x] 已通过（MVP 自动化测试） |
| **TC-02** | AI 越界改板与电气红线拦截 | 在 TC-01 基础上模拟 AI“顺手改坏”：意外断开 `MCU` 保护区中的 `NRST` 网络、将 `R3` 阻值由 `10k` 改为 `100k`、并静默放宽 `.ecfg` 最小线宽规则 | `edagit check --policy eda-guard.yaml` | 1. 返回非零退出码（BLOCKED）；<br>2. 精准报告 `scope-violation`（指出 `MCU` 区的 `R3` 与 `NRST` 越界）；<br>3. 精准报告 `rule-downgrade`（线宽规则被放宽）；<br>4. 生成可直接执行的局部回滚建议命令 | [x] 已通过（MVP 自动化测试） |
| **TC-03** | 手术刀级局部无损回滚 | 使用 TC-02 中“电源改对但 MCU 改坏”的工程状态 | `edagit rollback base --scope module:mcu` 后再跑 `edagit check` | 1. `MCU` 区的 `R3` 阻值与 `NRST` 网络无损恢复至基线；<br>2. `POWER` 区改对的 `SY8089/L1/R11/R12` **完好保留、零丢失**；<br>3. 追加写入的 V3 日志 `ticket` 严格递增且能被重新解析 0 报错；<br>4. 复跑 `edagit check` 转为 PASS（退出码 `0`） | [x] 已通过（MVP 自动化测试） |
| **TC-04** | 异常/损坏工程与缺项输入兜底 | 输入包含：缺失必填字段的脏 V3 日志行、未指定 LCSC 编号/封装的新增器件、或损坏的 `eda-guard.yaml` 策略文件 | `edagit diff` / `edagit check` | 1. 工具不崩溃（无未捕获异常堆栈）；<br>2. 清晰指出具体文件名、行号或缺失字段（如 `bom-hygiene` 告警）；<br>3. 保留待确认项清单，不擅自修改原工程文件 | [x] 已通过（MVP 自动化测试） |
| **TC-05** | MCP Agent 闭环自检与自修（扩展） | 通过 MCP Server 接入外部 AI Agent，下达带保护区约束的局部改板指令，并中途变更约束条件 | AI 调用 `eda_checkpoint` -> 修改 -> `eda_guard_check` -> `eda_scoped_rollback` | 1. MCP 返回结构化 JSON 诊断；<br>2. 条件变更或触发越界时能自动局部回滚并保持非目标模块零影响 | [x] 已实现 MCP Server 与 5 工具（待多模型实测） |
