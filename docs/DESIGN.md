# `edagit` 产品设计与技术架构文档

## 1. 项目定位与参赛策略

- **目标赛事**：嘉立创EDA「AI 驱动硬件开发工具生态热身赛」（工具生态赛道）
- **项目定位**。面向硬件工程师和 AI Agent，在既有 Git 流程中审查嘉立创 EDA 专业版工程改动，按策略检查风险，并在保留其他修改的前提下恢复选定记录。
- **实现进度**。下文为设计说明，实测范围和复现方法见 [验收表](ACCEPTANCE.md)。

---

## 2. 目标用户与全生命周期叙事（User Journey）

假设一名硬件工程师正在用嘉立创EDA专业版（`.eprj3`）+ Git + AI 编程助手迭代一块主控板（如 STM32 核心板）：

1. **阶段 1：立项与定基线（`edagit init`）**
   - 跑通 `v1.0` 后纳入 Git，用 `edagit init` 自动扫描工程并生成 `eda-guard.yaml`，将已验证稳定的 `MCU` 核心区和下载口标记为 `locked` 保护区。
2. **阶段 2：AI / 队友改板前划定施工区（`edagit checkpoint`）**
   - 迭代 `v1.1`（如将 LDO 替换为高效率 DC-DC 方案），在策略中仅开放 `power` 模块为允许改动范围，开工前记录安全基线。
3. **阶段 3：改完后的第一道防线（`edagit diff` + `edagit check`）**
   - 跳过数千行 V3 JSON 噪声，查看语义变更单（器件增删、网表变化、BOM 变更、规则变化）；
   - 门禁自动捕获越界风险（例如：`[FAIL] 保护区 [MCU] 中的 NRST 网络被意外断开，R3 阻值被误改`）。
4. **阶段 4：手术刀级局部抢救（`edagit rollback`）**
   - 执行 `edagit rollback HEAD --scope module:mcu`（或由 AI 通过 MCP 自动触发）；
   - 在副本中恢复命中 MCU 策略的记录，再解析工程，检查电源模块的修改是否保留。
5. **阶段 5：团队 PR 审查与 CI 门禁（GitHub Actions）**
   - 提 PR 时自动在评论区生成语义变更摘要表、门禁绿灯状态与单文件 HTML 红删绿增对比图，审图人可以下载报告做进一步检查。
6. **阶段 6：发版打样签核（`edagit release`）**
   - 使用 `edagit release` 输出 ECN、HTML 和 JSON 清单。可选的在线 DRC 需要单独核对客户端会话。Gerber、BOM、CPL 由用户在 EDA 内另行导出。

---

## 3. 与官方生态的互补关系

版本快照和工作区来自 Git 或本地 checkpoint。离线解析和审查不需要客户端。使用在线 DRC 时，桥接器通过 `session list` 寻找与目标工程路径唯一匹配的会话，再用 `invoke --session` 请求当前 PCB 的检查结果。当前阶段不自动打开工程或切换图页。

---

## 4. `.eprj3` 底层格式利用要点

根据官方 `easyeda/easyeda-eprj3-format` 规范：
- 目录结构：根索引 `*.eprj3` + `sch/<name>/*.esch2`（原理图）+ `*.ecfg`（规则）+ `*.evar`（变体）+ `pcb/*.epcb2`（PCB）+ `panel/*.epan2`（拼板）。
- **V3 Append-Only Log 机制**：`.esch2` / `.epcb2` 每行格式为 `{"type", "id", "ticket", ...} || {"key": "value", ...}`，通过递增 `ticket` 顺序记录增量变更，且桌面客户端支持磁盘双向实时热同步。
- **关键工程设计**：
  - **状态物化（Materializer）**：按 `ticket` 重放日志还原最新电路对象模型（`CircuitIR`），同时维护 `entityId -> { recordId, latestTicket, rawRecord }` 溯源表；
  - **局部回滚安全写入**：按目标作用域筛选记录，生成递增 `ticket` 的补偿日志，重新解析候选内容后保存撤销备份，再逐文件写入。

---

## 5. 六层技术架构（TypeScript / Node.js）

- **技术栈**：TypeScript + Node.js 20+、`commander`、`zod`、原生 stdio JSON-RPC、`vitest`、`tsup`。
- **模块划分**：
  1. `src/vcs/`：Git 历史快照读取（`git show` 内存读取，不污染工作区）与本地 checkpoint 管理。
  2. `src/parser/`：`.eprj3` 目录加载、V3 Log 容错解析、状态物化（`CircuitIR`）与溯源表。
  3. `src/diff/`：四维语义 Diff 引擎（器件 / 网表 / PCB / 规则）。
  4. `src/guard/`：`eda-guard.yaml` 策略解析、保护区越界检测与电气防呆规则集。
  5. `src/rollback/`：作用域筛选、V3 补偿记录生成、自检与撤销备份。
  6. `src/report/` + `src/cli/` + `src/mcp/` + `src/bridge/`：多端输出（Terminal / JSON / Markdown / 单文件 HTML）、CLI 命令、MCP Server 与官方 CLI 桥接器。

---

## 6. 56 天开发路线图（2026-12-18 至 2027-02-12）

- **Phase 1（第 1 周，MVP 闭环）**：搭建 TS 工程、实现 V3 Log 解析与 `CircuitIR`、语义 Diff、基础 Guard 检查、局部回滚核心与 CLI，跑通首批合成与真实 `.eprj3` 测试样例。
- **Phase 2（第 2~3 周，真实工程适配与加固）**：结合嘉立创EDA专业版客户端实测真实 `.eprj3` 工程的各类图元与热同步行为，完善原理图+PCB 联动校验与异常处理。
- **Phase 3（第 4~5 周，审查及工具集成）**：完成单文件 HTML（SVG 红删绿增）交互报告、MCP Server 8 个工具、GitHub Action 模板与官方 `easyeda-pro` CLI 联机终检。
- **Phase 4（第 6~8 周，样例打磨与社区发布）**：完善 4+ 梯度真实工程验收套件、持续在立创社区/GitHub 迭代发布、录制“改条件动态响应 + 局部回滚”演示视频并提交。
