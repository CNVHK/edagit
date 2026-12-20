# edagit

> **让硬件改板像软件提 PR 一样安全** —— 面向嘉立创EDA专业版（`.eprj3`）与 AI Agent 的**电路语义级 Git Diff、防越界门禁、局部手术刀回滚引擎与 GitHub Desktop 风格 PCB 工作台**。
>
> `#嘉立创EDA AI生态热身赛`

---

## 实机量化对比：原生 `git diff` vs `edagit diff`

同一份真实 `.eprj3` 改动（新增 1 颗 `R5` 电阻 + 7 根走线 + 2 个安装孔 + 2 块铺铜 + 1 条丝印）：

| 指标 | 原生 `git diff` | `edagit diff` | 差距 |
| :--- | :--- | :--- | :--- |
| **输出体积** | **1,639,917 字符（~1.64 MB）** | **416 字符** | **压缩 3,942 倍** |
| **大模型消耗估算** | **~468,548 Tokens**（撑爆 128K/200K 上下文） | **~119 Tokens** | **节省 99.97% Token** |
| **人类可读性** | 满屏 `updateTime`、UUID 与铺铜顶点坐标 | 15 行精确呈现器件、网表、逻辑走线与全量 PCB 图元 | 3 秒完成 Review |

---

## 为什么需要 `edagit`？

嘉立创EDA专业版 V3 推出了全新的文件夹化工程格式 `.eprj3`（`.esch2` / `.epcb2` 采用 Append-Only V3 追加日志格式并支持桌面端实时热同步），为硬件接入 Git 与 AI 生态打开了大门。但在真实改板与 AI 辅助设计中，仍有三大核心痛点未被解决：

1. **原生 `git diff` 不可读**：直接看 `.esch2` / `.epcb2` 的文本 diff，满屏都是递增 `ticket`、图元 UUID 与坐标噪声，人类无法 Review，AI 读取也极其耗费 Token。
2. **AI 改板极易“改 A 坏 B”**：让 AI 替换局部电路（如电源模块）时，常常意外断开相邻保护区网络、修改已定型器件、漏同步 PCB 或静默放宽 DRC 规则，缺乏自动拦截护栏。
3. **原生 Git 与客户端自带版本控制仅支持整工程全盘回滚**：当 AI 改了 3 个模块、2 个改对 1 个改坏时，无法像手术刀一样**只回滚改坏的器件、网络或模块**。

---

## 与嘉立创官方自带【版本控制】的定位区别

| 对比维度 | 嘉立创官方自带【版本控制】 | `edagit` |
| :--- | :--- | :--- |
| **工作流生态** | 封闭在客户端 GUI / 云端工作区内 | **原生融入 Git / GitHub / GitLab**，支持软硬件同仓与 PR 流程 |
| **变更审查（Diff）** | 打开历史快照肉眼找不同 | **四维电路语义 Diff**（器件 / 网表 / 全量 PCB / 规则）+ 深色真实封装 CAD 视图 |
| **回滚粒度** | 整工程全盘回滚 | **按器件 / 网络 / 模块无损局部回滚 + 一键 Undo**（V3 追加日志补偿写入 + 热同步） |
| **防越界门禁** | 无策略拦截 | **`eda-guard.yaml` 契约守门员**（保护区锁死、电气底线、规则放宽、超板框检查） |
| **AI / 自动化支持** | 面向人类手动点选 | **CLI + GitHub Desktop 工作台 + `.eext` 伴生插件 + MCP Server + GitHub Action** |

---

## 核心功能一览

- **`edagit init`**：扫描 `.eprj3` 工程并生成 `eda-guard.yaml` 保护区策略模板。
- **`edagit serve`**：启动 **GitHub Desktop 风格 PCB Git 工作台**（左侧 `Changes / History` 双标签 + 勾选局部回滚 + 底部直接 Commit；右侧 1:1 真实深色 PCB 焊盘/钻孔/丝印/走线/铺铜/禁区/挖槽交互渲染）。
- **`edagit tree` / `edagit log`**：查看受影响的 Git 分支/提交树、本地 `checkpoint` 快照与 `undo` 回滚栈。
- **`edagit checkpoint`**：在 AI 或工程师动工前打轻量级安全快照。
- **`edagit diff`**：对比任意目录、`checkpoint:<name>` 或 Git Ref，输出终端/JSON/PR Markdown/单文件交互式 HTML 报告。
- **`edagit check`**：按 `eda-guard.yaml` 检查保护区越界、断网/悬空网、规则静默放宽、BOM 缺项、`sch-pcb-sync` 与 `out-of-board`。
- **`edagit rollback` & `edagit undo`**：手术刀级局部回滚（原理图 + PCB 器件位置与角度），并支持基于递增 V3 `ticket` 的无损撤销回滚。
- **`edagit release`**：生成正式 `ECN.md` 工程变更单、`diff-report.html` 与 `manifest.json` 发版包。
- **`edagit mcp serve`**：启动标准 MCP Server，向 Claude Code / Cursor / Codex 等 AI Agent 暴露 6 个工程护栏工具。
- **`edagit doctor`**：探测本机 Node.js 与 `lceda-pro` / `easyeda-pro` CLI 环境。

---

## 嘉立创EDA专业版 `.eext` 伴生扩展

`edagit` 提供轻量伴生扩展 **`dist/edagit-companion.eext`**，可直接集成到嘉立创EDA专业版顶部菜单栏：

1. 在仓库根目录执行：
   ```bash
   pnpm build && pnpm pack:eext
   ```
2. 打开嘉立创EDA专业版：`高级 -> 扩展管理器 -> 导入扩展`，选择生成的 `dist/edagit-companion.eext`。
3. 终端启动本地服务：
   ```bash
   edagit serve projects/edagit_test
   ```
4. 在嘉立创EDA专业版顶部菜单点击 **`edagit -> 打开 PCB Git Desktop 工作台...`**，即可在编辑器内嵌窗口中直接审查 Diff、点击局部回滚/Undo 并实时看到画布热刷新。

---

## 快速开始

```bash
# 安装依赖并构建
pnpm install
pnpm typecheck
pnpm build
pnpm pack:eext

# 运行全部自动化验收与集成测试
pnpm test

# 链接全局短命令（可选）
npm link

# 启动 GitHub Desktop 风格 PCB 工作台
edagit serve projects/edagit_test --open
```

---

## 文档导航

- [产品设计与技术架构文档](docs/DESIGN.md)
- [目标验收表（比赛验收标准）](docs/ACCEPTANCE.md)
- [GitHub Action PR 门禁模板](action/README.md)
