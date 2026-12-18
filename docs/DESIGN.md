# `edagit` 产品设计与技术架构文档

## 1. 项目定位与参赛策略

- **目标赛事**：嘉立创EDA「AI 驱动硬件开发工具生态热身赛」（工具生态赛道）
- **一句话定位**：面向嘉立创EDA专业版 `.eprj3` 工程与 AI Agent 的**电路语义级 Git Diff、防越界门禁与局部手术刀回滚引擎**。
- **核心策略（卖水人定位）**：
  - 不与全栈 AI 画板工具卷“从零生成原理图/PCB”，也不与纯 2D 视觉检查工具硬碰硬；
  - 专注于补齐嘉立创推出 `.eprj3` 文件夹化格式后的上层工程基建空白——**无论人类还是任何 AI Agent 改板，都需要“看得懂改了什么、拦得住越界误改、撤得回局部错误”的安全护栏**。

---

## 2. 目标用户与全生命周期叙事（User Journey）

假设一名硬件工程师正在用嘉立创EDA专业版（`.eprj3`）+ Git + AI 编程助手迭代一块主控板（如 STM32 核心板）：

1. **阶段 1：立项与定基线（`edagit init`）**
   - 跑通 `v1.0` 后纳入 Git，用 `edagit init` 自动扫描工程并生成 `eda-guard.yaml`，将已验证稳定的 `MCU` 核心区和下载口标记为 `locked` 保护区。
2. **阶段 2：AI / 队友改板前划定施工区（`edagit checkpoint`）**
   - 迭代 `v1.1`（如将 LDO 替换为高效率 DC-DC 方案），在策略中仅开放 `power` 模块为允许改动范围，开工前记录安全基线。
3. **阶段 3：改完后的第一道防线（`edagit diff` + `edagit check`）**
   - 跳过数千行 V3 JSON 噪声，3 秒看清语义变更单（器件增删、网表变化、BOM 变更、规则变化）；
   - 门禁自动捕获越界风险（例如：`[FAIL] 保护区 [MCU] 中的 NRST 网络被意外断开，R3 阻值被误改`）。
4. **阶段 4：手术刀级局部抢救（`edagit rollback`）**
   - 执行 `edagit rollback HEAD --scope module:mcu`（或由 AI 通过 MCP 自动触发）；
   - 仅无损还原被误改的 `MCU` 局部电路，**完好保留改对的新电源模块**，并触发嘉立创EDA 客户端实时热刷新。
5. **阶段 5：团队 PR 审查与 CI 门禁（GitHub Actions）**
   - 提 PR 时自动在评论区生成语义变更摘要表、门禁绿灯状态与单文件 HTML 红删绿增对比图，审图人在浏览器 2 分钟即可放心 Approve。
6. **阶段 6：发版打样签核（`edagit release`）**
   - 联动本机 `easyeda-pro` CLI 自动跑官方权威 DRC=0 终检、打包 Gerber/BOM/CPL，并输出正式的 `ECN` 工程变更单归档。

---

## 3. 与官方生态的互补关系

1. **对比官方自带【版本控制】**：官方内置功能是封闭在客户端 GUI/云端内的整工程存档树，缺乏 Git/PR 集成、语义 Diff、局部回滚、保护区策略和 AI/CI 无头调用能力；`edagit` 专攻 `.eprj3` + Git + AI 协同闭环。
2. **联动官方 `easyeda-pro` CLI**：
   - **离线核心层（纯 `.eprj3` 解析）**：不依赖桌面客户端，在任何终端和 GitHub Actions Linux 容器中毫秒级运行 Diff / Guard / Rollback；
   - **联机增强层（探测到官方 CLI 时启用）**：按需调用官方权威 DRC/ERC、导出图纸和 Gerber/BOM，避免重复造轮子。

---

## 4. `.eprj3` 底层格式利用要点

根据官方 `easyeda/easyeda-eprj3-format` 规范：
- 目录结构：根索引 `*.eprj3` + `sch/<name>/*.esch2`（原理图）+ `*.ecfg`（规则）+ `*.evar`（变体）+ `pcb/*.epcb2`（PCB）+ `panel/*.epan2`（拼板）。
- **V3 Append-Only Log 机制**：`.esch2` / `.epcb2` 每行格式为 `{"type", "id", "ticket", ...} || {"key": "value", ...}`，通过递增 `ticket` 顺序记录增量变更，且桌面客户端支持磁盘双向实时热同步。
- **关键工程设计**：
  - **状态物化（Materializer）**：按 `ticket` 重放日志还原最新电路对象模型（`CircuitIR`），同时维护 `entityId -> { recordId, latestTicket, rawRecord }` 溯源表；
  - **局部回滚安全写入**：计算目标作用域（模块/器件/网络）的依赖闭包后，基于基线状态生成**合法递增 `ticket` 的补偿日志行**（恢复或软删除），先在临时副本中重新解析自检通过，再原子写回原文件。

---

## 5. 六层技术架构（TypeScript / Node.js）

- **技术栈**：TypeScript + Node.js 20+、`commander`、`zod`、`@modelcontextprotocol/sdk`、`vitest`、`tsup`。
- **模块划分**：
  1. `src/vcs/`：Git 历史快照读取（`git show` 内存读取，不污染工作区）与本地 checkpoint 管理。
  2. `src/parser/`：`.eprj3` 目录加载、V3 Log 容错解析、状态物化（`CircuitIR`）与溯源表。
  3. `src/diff/`：四维语义 Diff 引擎（器件 / 网表 / PCB / 规则）。
  4. `src/guard/`：`eda-guard.yaml` 策略解析、保护区越界检测与电气防呆规则集。
  5. `src/rollback/`：作用域依赖闭包计算、V3 补偿记录生成、自检与原子落盘。
  6. `src/report/` + `src/cli/` + `src/mcp/` + `src/bridge/`：多端输出（Terminal / JSON / Markdown / 单文件 HTML）、CLI 命令、MCP Server 与官方 CLI 桥接器。

---

## 6. 56 天开发路线图（2026-12-18 至 2027-02-12）

- **Phase 1（第 1 周，MVP 闭环）**：搭建 TS 工程、实现 V3 Log 解析与 `CircuitIR`、语义 Diff、基础 Guard 检查、局部回滚核心与 CLI，跑通首批合成与真实 `.eprj3` 测试样例。
- **Phase 2（第 2~3 周，真实工程适配与加固）**：结合嘉立创EDA专业版客户端实测真实 `.eprj3` 工程的各类图元与热同步行为，完善原理图+PCB 联动校验与异常处理。
- **Phase 3（第 4~5 周，高分杀手锏）**：完成单文件 HTML（SVG 红删绿增）交互报告、MCP Server 5 大工具、GitHub Action 模板与官方 `easyeda-pro` CLI 联机终检。
- **Phase 4（第 6~8 周，样例打磨与社区发布）**：完善 4+ 梯度真实工程验收套件、持续在立创社区/GitHub 迭代发布、录制“改条件动态响应 + 局部回滚”演示视频并提交。
