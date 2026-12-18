# edagit

> **让硬件改板像软件提 PR 一样安全** —— 面向嘉立创EDA专业版（`.eprj3`）与 AI Agent 的**电路语义级 Git Diff、防越界门禁与局部手术刀回滚引擎**。
>
> `#嘉立创EDA AI生态热身赛`

---

## 为什么需要 `edagit`？

嘉立创EDA专业版 V3 推出了全新的文件夹化工程格式 `.eprj3`（`.esch2` / `.epcb2` 采用 Append-Only V3 追加日志格式并支持桌面端实时热同步），为硬件接入 Git 与 AI 生态打开了大门。但在真实改板与 AI 辅助设计中，仍有三大核心痛点未被解决：

1. **原生 `git diff` 不可读**：直接看 `.esch2` / `.epcb2` 的文本 diff，满屏都是递增 `ticket`、图元 UUID 与坐标噪声，人类无法 Review，AI 读取也极其耗费 Token。
2. **AI 改板极易“改 A 坏 B”**：让 AI 替换电源模块时，常常意外断开相邻 MCU 引脚、修改已有网络或静默放宽 DRC 规则，缺乏自动化的防越界护栏（Guardrail）。
3. **原生 Git 与官方版本控制只能“整工程回滚”**：当 AI 改了 3 个模块、2 个改对 1 个改坏时，只能全盘回退重来，无法像手术刀一样**只回滚改坏的器件、网络或模块**。

---

## 与嘉立创官方自带【版本控制】的定位区别

| 对比维度 | 嘉立创官方自带【版本控制】 | `edagit` |
| :--- | :--- | :--- |
| **工作流生态** | 封闭在客户端 GUI / 云端工作区内 | **原生融入 Git / GitHub / GitLab**，支持软硬件同仓与 PR 流程 |
| **变更审查（Diff）** | 打开历史快照肉眼找不同 | **四维电路语义 Diff**（器件 / 网表 / PCB / 规则）+ 交互式 HTML 对比报告 |
| **回滚粒度** | 整工程全盘回滚 | **按器件 / 网络 / 模块无损局部回滚**（基于 V3 追加日志补偿写入 + 客户端热刷新） |
| **防越界门禁** | 无策略拦截 | **`eda-guard.yaml` 契约守门员**（保护区锁死、电气底线校验、CI 阻断合并） |
| **AI / 自动化支持** | 面向人类手动点选 | **无头 CLI + MCP Server + GitHub Action**，支持 AI 自动“快照 → 自检 → 局部回滚”闭环 |

---

## 核心功能一览

- **`edagit init`**：初始化 `.eprj3` 项目的 Git 规范，自动扫描工程生成 `eda-guard.yaml` 保护区策略模板。
- **`edagit checkpoint`**：在 AI 或工程师动工前打轻量级安全快照。
- **`edagit diff`**：对比任意两个 Git Commit 或工作区，输出器件/网表/PCB/规则四维语义变更（支持终端摘要、JSON、PR Markdown、单文件 HTML 可视化对比报告）。
- **`edagit check`**：根据 `eda-guard.yaml` 检查是否存在保护区越界改动、新增悬空网络、规则静默放宽、BOM 缺项等问题。
- **`edagit rollback`**：按 `--scope module:<name>`、`--components`、`--nets` 精准局部回滚，只撤销改坏的局部电路，完好保留改对的部分。
- **`edagit mcp serve`**：启动标准 MCP Server，让 Claude Code / Cursor / Codex 等 AI Agent 原生拥有改板安全护栏。
- **`edagit release`**（可选联机联动官方 `easyeda-pro` CLI）：自动运行官方权威 DRC 终检、打包 Gerber/BOM 并生成 ECN 工程变更单。

---

## 快速开始（MVP 开发中）

```bash
# 安装依赖并构建
pnpm install
pnpm build

# 运行自动化验收与单元测试
pnpm test

# 使用 CLI
node dist/cli/index.js --help
```

---

## 文档导航

- [产品设计与技术架构文档](docs/DESIGN.md)
- [目标验收表（比赛验收标准）](docs/ACCEPTANCE.md)
