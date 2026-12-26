# edagit

> **AI 硬件开发时代的安全气囊与事务层** —— 面向嘉立创EDA专业版（`.eprj3`）与 AI Agent 的**电路语义级 Git Diff、硬护栏门禁、分域手术刀回滚引擎与嵌入式 PCB Git Desktop 工作台**。
>
> 参赛话题：`#嘉立创EDA AI生态热身赛` · 参赛赛道：**工具生态赛道（插件 / CLI / MCP）**

---

## 为什么需要 `edagit`？

AI 越能直接修改 `.eprj3` 硬件工程，工程师就越不敢放手让 AI 动自己的板子：

1. **原生 `git diff` 不可读、极耗 Token**：`.esch2` / `.epcb2` 虽然是纯文本 V3 追加日志，但改一颗电阻、走几根线就会产生上千行 `ticket`、UUID 与顶点坐标噪声。
2. **AI 改板极易“改 A 坏 B”**：让 AI 调整局部电路时，可能顺手删掉去耦电容、把器件翻到底层、改了阻值却忘了换 LCSC 料号、静默放宽线宽/差分对规则，甚至改动 4 层板物理叠层。
3. **传统 Git 与客户端自带版本管理只能“全盘回滚”**：当 AI 一次改了 5 处、4 处改对 1 处改坏时，无法像手术刀一样**只回滚改坏的那一颗器件、那一条网络或仅回滚 PCB 布局**。

### 实机量化对比：原生 `git diff` vs `edagit diff`

同一份真实 `.eprj3` 工程改动（新增 `R5` 电阻 + 7 根走线 + 2 个安装孔 + 2 块铺铜 + 1 条丝印）：

| 指标 | 原生 `git diff` | `edagit diff` | 差距 |
| :--- | :--- | :--- | :--- |
| **输出体积** | **1,639,917 字符（~1.64 MB）** | **416 字符** | **压缩 3,942 倍** |
| **大模型消耗估算** | **~468,548 Tokens**（撑爆 128K/200K 上下文） | **~119 Tokens** | **节省 99.97% Token** |
| **人类可读性** | 满屏 `updateTime`、UUID 与多边形坐标 | 15 行精确呈现器件、网表、逻辑走线与全量 PCB 图元 | 3 秒完成 Review |

### 与嘉立创官方自带【版本控制】的定位区别

| 对比维度 | 嘉立创官方自带【版本控制】 | `edagit` |
| :--- | :--- | :--- |
| **工作流生态** | 封闭在客户端 GUI / 云端工作区内 | **原生融入 Git / GitHub / GitLab**，支持软硬件同仓与 PR 门禁 |
| **变更审查（Diff）** | 打开历史快照肉眼找不同 | **四维电路语义 Diff**（器件 / 网表 / 全量多层 PCB / 规则与叠层）+ 1:1 真实封装 CAD 视图 |
| **回滚粒度** | 整工程全盘回滚 | **按器件 / 网络 / 模块 + 分域（`all \| sch \| pcb`）无损局部回滚 + 一键 Undo** |
| **防越界门禁** | 无策略拦截 | **`eda-guard.yaml` 契约门禁** + 内置去耦误删/翻面/叠层变动/BOM 料号漂移防呆 |
| **AI / 自动化支持** | 面向人类手动点选 | **CLI + 内嵌 `.eext` 工作台 + MCP Server（7 工具）+ 多模型审查解释 + GitHub Action** |

---

## 核心功能全景

### 1. 深度适配嘉立创专业版 `.eprj3` 高级工程特性
- **全量 PCB 物理几何解析与 1:1 渲染**：板框（`BOARD_OUTLINE`）、直线与真实圆弧走线（`LINE`/`ARC` 渲染为 SVG `<path d="M ... A ...">`）、通孔与盲埋孔（`startLayer`/`endLayer`）、独立焊盘/安装孔、铺铜/填充、禁区、挖槽、丝印/文字、泪滴、以及嵌入 `FOOTPRINT` 真实焊盘与丝印。
- **多层板与物理叠层（4/6/8 层板）**：解析全部 `LAYER` 与 `LAYER_PHYS`（材料、板厚、铜厚、介电常数 Er、损耗角），自动派生 `pcb.copperLayers` 与 `pcb.totalThicknessMil`，内层走线/铺铜按层着色，叠层变更自动触发 `stackup-changed` 拦截。
- **原理图未同步 PCB 也能推导真网表**：从 `SYMBOL` 引脚、`SCH_PAGE` 导线、T 型节点、电源符号与跨页 `Global Net Name` / `NETPORT` 使用 Union-Find 求解连通性，画完原理图导线无需同步 PCB 即可直接看到网络拓扑变更。
- **器件制造属性与完整 4.x 设计规则**：追踪器件顶/底层翻面（`layerId`）、`DNP`、`Add into BOM`、`Convert to PCB`、`locked`，自动过滤删除遗留的空壳 `COMPONENT`；覆盖最小间距、最小线宽、过孔外径/内径、差分对线宽/间距/等长公差、孔间距、爬电距离、盲埋孔与内电层花焊盘规则。
- **多 PCB 工程与 `.epan2` 拼板**：自动识别多 `.epcb2` 工程并在工作台支持按板切换；解析 `.epan2` 拼板文件的 `VCUT`、邮票孔与板框变更。

### 2. 嘉立创内嵌 PCB Git Desktop 工作台（`.eext` 伴生扩展）
- 对齐嘉立创专业版原生工业深灰 UI、点阵网格与朴素高亮风格（点击器件/网络即高亮，不加粗不发光不框选）。
- **SSE 保存自动实时刷新（`/api/events`）**：在嘉立创 EDA 中按 `Ctrl+S` 保存后，面板自动无感刷新并保持当前画布缩放/平移位置。
- 左侧 `Changes / History` 双视图，支持勾选器件/网络、选择回滚域（`全部域 / 仅 PCB / 仅原理图`）执行手术刀回滚、一键 `Undo`、创建 `Checkpoint` 与直接 `Commit`。

### 3. CLI、MCP Server 与多模型审查解释
- **`edagit init / checkpoint / diff / check / rollback / undo / release / tree / serve / doctor`**：覆盖完整本地与 CI/PR 工作流。
- **`edagit explain` & `edagit provider`**：采用标准 OpenAI 兼容协议（零第三方 SDK 依赖），环境变量一键切换 DeepSeek / 通义千问 / 豆包 / Kimi / OpenAI 等模型；**未配置 Key 或模型不可用时自动无报错降级为确定性工程规则摘要**。
- **`edagit mcp serve`**：暴露 7 个标准 MCP 工具（`eda_project_summary`、`eda_checkpoint`、`eda_semantic_diff`、`eda_guard_check`、`eda_scoped_rollback`、`eda_undo_rollback`、`eda_explain_diff`），供外部 AI Agent 实现「快照 → 改板 → 护栏验收 → 违规自动局部回滚」闭环。

---

## 快速开始与安装

环境要求：**Node.js >= 20**、**pnpm**（或 npm）、**Git**。

```bash
# 1. 克隆并安装依赖
git clone https://github.com/CNVHK/edagit.git
cd edagit
pnpm install

# 2. 类型检查、构建与打包嘉立创伴生扩展 (.eext)
pnpm typecheck
pnpm build
pnpm pack:eext

# 3. 运行全量自动化验收与集成测试（6 个测试套件，21 项用例）
pnpm test

# 4. 链接全局短命令 edagit（可选）
npm link
```

### 导入嘉立创 EDA 专业版伴生扩展（`.eext`）

1. 在嘉立创 EDA 专业版顶部菜单选择：**`高级 -> 扩展管理器 -> 导入扩展`**，选择仓库生成的 [`dist/edagit-companion.eext`](dist/edagit-companion.eext)。
2. 在终端启动本地工作台服务：
   ```bash
   edagit serve projects/edagit_test
   ```
3. 在嘉立创 EDA 顶部菜单点击 **`edagit -> 打开 PCB Git Desktop 工作台...`**（或直接用浏览器访问 `http://127.0.0.1:19876`）。

---

## 可复现测试案例（零客户端依赖，直接运行）

仓库内置真实嘉立创专业版 `.eprj3` 工程（`projects/edagit_test`，含 ESP32S3 开发板 + R1~R8 + 真实 `PCB1.epcb2`）与完整自动化测试套件，无需登录、无需联网即可复现：

| # | 复现命令 | 预期结果 |
| :--- | :--- | :--- |
| **1** | `pnpm test` | 6 个测试文件（`acceptance` / `real-eprj3` / `advanced-pcb` / `release` / `server` / `explain`）全部通过，覆盖语义 Diff、越权拦截、4 层板叠层、器件翻面/去耦防呆、多页跨页网表、分域回滚 + Undo、SSE 热刷新与多模型降级 |
| **2** | `edagit diff d61ff64 HEAD --project projects/edagit_test --html demo-diff.html` | 退出码 `0`；终端输出新增器件（`R5~R8`）、网络拓扑变更与逻辑走线统计，并生成可离线打开的 1:1 深色交互式 PCB Diff 报告 `demo-diff.html` |
| **3** | `edagit explain d61ff64 HEAD --project projects/edagit_test --offline` | 退出码 `0`；零 API Key 下输出结构化中文工程变更摘要与复查建议（`deterministic-v1`） |
| **4** | `edagit release 3528391..d61ff64 --project projects/edagit_test --out release-demo --tag v1.0.0` | 退出码 `0`；在 `release-demo/` 生成正式 `ECN.md`、`diff-report.html` 与 `manifest.json` 发版归档包 |
| **5** | `edagit serve projects/edagit_test` | 启动本地工作台服务 `http://127.0.0.1:19876`，支持实时查看真实 PCB/原理图 Diff、勾选局部回滚/Undo 与保存自动刷新 |

更多细粒度验收断言见 [目标验收表 (`docs/ACCEPTANCE.md`)](docs/ACCEPTANCE.md)。

---

## 多模型兼容性说明

`edagit explain` 与 MCP `eda_explain_diff` 仅通过环境变量读取模型配置（**API Key 绝不落盘、不入库、不打印**）：

```powershell
$env:EDAGIT_LLM_API_KEY  = "<你的 Key>"
$env:EDAGIT_LLM_BASE_URL = "https://api.deepseek.com/v1"   # 可替换为百炼/方舟/Kimi/OpenAI 等任意兼容地址
$env:EDAGIT_LLM_MODEL    = "deepseek-chat"
edagit provider                                            # 查看配置状态（不回显 Key）
edagit explain d61ff64 HEAD --project projects/edagit_test
```

未设置 Key 或切换至不可用模型时，工具自动平滑降级为内置确定性工程规则引擎，核心 Diff / 门禁 / 回滚功能 100% 离线可用。目前已完成 **5 家主流模型厂商（DeepSeek / 阿里云通义千问 / Moonshot Kimi / 智谱 GLM / OpenAI）** 同一真实任务的实机验证，完整记录见 [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md#二多模型兼容性验证记录按赛事评分说明准备)。

---

## 已知限制（Known Limitations）

为避免误用，诚实说明当前版本边界：

1. **格式支持范围**：专注嘉立创 EDA 专业版 V3 文件夹工程（`.eprj3`：`.esch2` / `.epcb2` / `.epan2` / `.ecfg`）；暂不直接解析旧版 SQLite 单文件 `.eprj2` 或 `.epro2` 压缩包（需先在嘉立创中另存为 `.eprj3` 文件夹工程）。
2. **在线 DRC 依赖客户端**：离线门禁（保护区、叠层、规则降级、去耦误删、翻面、BOM 料号漂移、超板框）完全无需客户端；`--drc` 在线 DRC 检查需本机安装嘉立创 EDA 专业版（未安装时自动优雅跳过）。
3. **局部回滚同步机制**：通过向对应 `.esch2` / `.epcb2` 文档节追加严格递增 `ticket` 的 V3 补偿记录实现热刷新安全回滚；若嘉立创客户端当前存在未保存的内存编辑，建议先保存后再执行局部回滚。
4. **原理图总线与复杂层次复用块**：已支持多页 `Global Net Name` / `NETPORT` / `NETFLAG` 与导线 T 型节点推导，总线（`BUS`）位宽展开与层次子图多通道实例化仍在演进中。

---

## 文档导航

- [目标验收表与多模型验证记录](docs/ACCEPTANCE.md)
- [产品设计与技术架构文档](docs/DESIGN.md)
- [GitHub Action PR 门禁模板](action/README.md)
