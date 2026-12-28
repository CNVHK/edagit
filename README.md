# edagit · 嘉立创 EDA 工程变更审查与局部回滚

**工具生态赛道** · #嘉立创EDA AI生态热身赛

[观看 1 分 48 秒参赛短片](https://github.com/CNVHK/edagit/raw/refs/heads/main/docs/promo/edagit-promo.mp4) · [3 分 54 秒原理讲解](https://github.com/CNVHK/edagit/raw/refs/heads/main/docs/edagit-explainer.mp4) · [98 秒实测演示](https://github.com/CNVHK/edagit/raw/refs/heads/main/docs/edagit-demo.mp4) · [下载扩展 v0.3.0](https://github.com/CNVHK/edagit/raw/refs/heads/main/docs/edagit-companion-0.3.0.eext)

[![点击观看 edagit 参赛短片，改错一处，只撤一处](docs/promo/edagit-cover.png)](https://github.com/CNVHK/edagit/raw/refs/heads/main/docs/promo/edagit-promo.mp4)

参赛短片用工程截图、交互报告和动画演示改板审查。00:28 对照原理图与 PCB，00:50 检查风险，01:08 只回滚 R1 的布局，保留 22 kΩ 和 9 条新走线，01:14 展示 H610 六层板实测。开场的 3,942 倍是[历史样例](https://github.com/CNVHK/edagit/blob/927064c/README.md)中原始差异与摘要的字符数之比。

[中文字幕](docs/promo/edagit-zh.srt) · [章节与发布文案](docs/promo/发布文案.md)

[复杂工程实测](docs/BENCHMARK.md) · [目标验收表](docs/ACCEPTANCE.md) · [技术设计](docs/DESIGN.md) · [GitHub Actions](action/README.md) · [参赛核对表](docs/COMPETITION.md) · [赛事官网](https://oshwhub.com/activities/ai-hardware-tool-ecosystem)

硬件工程师让 AI 把 R1 从 10K 改为 4.7k，结果发现主控 U1 也被移出了板框。怎样保留改对的阻值，只撤回错误的布局？edagit 读取嘉立创 EDA 专业版 V3 文件夹工程，在 Git 提交、快照和工作区之间比较器件、网络、PCB 和规则。它可以检查锁定区域，预览回滚范围，按器件、网络或模块恢复选定文件，并再次检查结果。

![插件原理图页面实测，ESP32S3 和 R1–R8 使用工程自带符号](docs/plugin-schematic.png)

原理图和离线报告直接读取每页的内嵌符号库、子部件、引脚、器件属性和图片。用顶部下拉框切换图页，点击「整页图框」检查标题栏，点击「适应画布」回到电路区域。未能解析的具名符号标记为「缺符号」。这是基于工程记录的 SVG 预览，字体和特殊图元与原生客户端可能有差异。

## 从源码复现

需要 Node.js 20+、Git 和 pnpm。请从项目 GitHub 页面复制克隆地址，执行普通的 `git clone` 后进入仓库根目录。测试使用历史提交 `3528391`、`d61ff64`、`0267ce6`，下载源码 ZIP 会缺少这些对象。浅克隆可先运行 `git fetch --unshallow`。

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm demo
pnpm agent:review
```

安装依赖后，以下案例可离线运行，无需 EDA 客户端、模型密钥或全局安装。命令中的 `node dist/cli/index.js` 可在执行 `npm link` 后简写为 `edagit`。

| 案例 | 在仓库根目录运行 | 预期结果 |
| --- | --- | --- |
| 真实 Git 版本对比 | `node dist/cli/index.js diff d61ff64 0267ce6 --project projects/edagit_test --html demo-diff.html` | 新增 R5–R8、4 条网络、9 条逻辑走线，GND 增加 R5.2。打开 HTML 可在 PCB 和原理图之间切换并定位器件。 |
| 越界拦截与局部修复 | `pnpm demo` | 临时副本中 U1 越界触发 `BLOCKED`，仅恢复 PCB 后为 `PASS`，R1 保持 4.7k。Undo 后再次拦截。脚本核对每一步的退出码，全部符合预期才返回 0。 |
| 原理图未同步 PCB | `pnpm exec vitest run tests/real-eprj3.test.ts -t infers` | 仅向历史原理图副本添加两段导线，推导出唯一新增网络 R8.1 ↔ U1.20。PCB 字节不变，圆弧以 SVG 弧段绘制。 |
| 离线审查摘要 | `node dist/cli/index.js explain d61ff64 0267ce6 --project projects/edagit_test --offline` | 中文列出器件、网络和布线变化，末尾标明 `deterministic-v1`。 |
| 工程变更归档 | `node dist/cli/index.js release 3528391..d61ff64 --project projects/edagit_test --out release-demo --tag v1.0.0` | 生成 `ECN.md`、`diff-report.html`、`manifest.json`。清单含 5 个新增器件、6 条新增网络。 |

每次 `pnpm demo` 都生成独立的 `review-runs/demo-*/` 目录，包含四份 HTML 和一份记录命令、标准输出及退出码的 `run.json`。第一次对比使用真实提交。后续误移动作由 [演示脚本](scripts/demo.mjs) 在 `0267ce6` 临时副本中模拟，脚本结束时清理副本。视频由这组运行日志节选和 HTML 实际操作画面组成。

在上述两个固定版本上，`git diff --no-ext-diff --no-color d61ff64 0267ce6 -- projects/edagit_test` 的输出为 1,710,675 字节，关闭颜色的 edagit 终端摘要为 553 字节。摘要只列出选定语义变化，无法用来恢复原始补丁。该数字只描述这个样例的输出大小。

## 让 Agent 在副本上改板

`pnpm agent:review` 启动真实的 MCP 子进程，读取样例位号，生成带检查点的候选工程。脚本提交固定的两项改动，根据门禁返回的违规位号预览并撤回错误移动，再检查和比对剩余改动。输出目录 `review-runs/agent-*/` 含调用记录 `trace.jsonl` 和结果 `result.json`。这条复现路径无需在线模型。

接入自己的 Agent 时，可以用 `eda_project_summary` 的 `refs` 参数查询原值，再调用 `eda_edit_candidate`。也可把以下结构保存为 `edits.json`，执行 `pnpm agent:review edits.json <工程目录> <策略文件>`。示例坐标来自历史样例，单位为 mil。

```json
[
  {"op":"resistance","ref":"R1","from":"10K","to":"4.7k"},
  {"op":"move","ref":"U1","from":{"x":170,"y":200},"to":{"x":2470,"y":200}}
]
```

- 每批最多 64 个位号，每个位号一次。拒绝过期原值、重复目标、歧义位号及多 PCB 自动编辑。只在系统临时目录复制 EDA 数据并建立 `checkpoint:before`。候选目录见 `targetDir`，复核完成后可清理。运行记录含本机路径与工程信息，公开前请脱敏。
- 仅对计划中命中锁区或越界错误的移动执行一次 PCB 域回滚。其他违规保留给人工处理。复查仍被阻断或所有修改都被撤回时命令返回非零。脚本不会合入原工程、重布走线、替换采购料号或运行客户端 DRC。
- 运行 `pnpm samples` 下载固定版本的嘉立创公开样例并校验文件，再用 `pnpm benchmark` 复测四层板、六层主板和一项四 PCB 工程。[结果及限制](docs/BENCHMARK.md)

## 在自己的工程上使用

保存客户端编辑，备份工程。下例在一个已纳入 Git 的 **工程目录** 内运行，使用已链接的 `edagit`。首次运行 `edagit init` 会生成策略文件，已有策略时请直接编辑。示例策略将 U1 归入锁定模块。

```yaml
version: 1
modules:
  mcu:
    components: [U1]
lockedModules: [mcu]
checks:
  checkOutOfBoard: true
  checkStackupChange: true
  requireBomMetadata: true
```

```bash
edagit checkpoint --name before
# 完成改板并保存后
edagit diff checkpoint:before
edagit check checkpoint:before --html check.html
# 确认变更范围后再执行写入
edagit rollback checkpoint:before --scope module:mcu --domain pcb --dry-run
edagit rollback checkpoint:before --scope module:mcu --domain pcb
edagit check checkpoint:before
# 如需撤销回滚，先查看列表
edagit undo --list
```

- 检查出现阻断项返回 1，策略读取失败返回 2。仅有警告时允许通过。模块回滚默认读取目标工程的 `eda-guard.yaml`，自定义路径需显式传入 `--policy`。同名快照会被拒绝。
- `--domain pcb` 或 `--domain sch` 限定器件、网络的回滚范围，默认 `all`。另加 `--rules` 会恢复支持的 `.ecfg` 规则，叠层、PCB 内嵌规则仍需人工复核。执行 `edagit undo` 可撤销最近一次回滚，请避免与其他编辑同时写入。
- 策略可检查越界、悬空网络、规则放宽、叠层变化、去耦电容删除、翻面、封装变更、料号与阻值不一致等。去耦识别是基于位号和电源网络的启发式判断。板框检查使用器件原点和板框外接矩形，无法保证整个封装都在不规则板内。

## 客户端、自动化与可选模型

1. **工作台**。在仓库根目录执行 `node dist/cli/index.js serve projects/edagit_test`，浏览器打开 <http://127.0.0.1:19876>。支持查看历史、选择器件或网络、保存后刷新、回滚和撤销。仅在可信本机运行。工作台写入操作会直接修改所选工程。
2. **伴生扩展**。下载上方 v0.3.0 安装包，或在构建后执行 `pnpm pack:eext` 生成 `dist/edagit-companion.eext`。在嘉立创 EDA 专业版扩展管理器中导入安装包，保持第 1 步的本地服务运行，从 edagit 菜单打开工作台。修改源码并重新构建后需重新打包。
3. **MCP 与 CI**。`node dist/cli/index.js mcp serve` 通过标准输入输出提供工程摘要、候选改板、快照、对比、门禁、回滚、撤销和解释共 8 个工具。仓库包含 [PR 门禁](.github/workflows/edagit-pr-guard.yml) 和 [完整复现流程](.github/workflows/verify.yml)。
4. **在线 DRC**。参考[官方 CLI 指南](https://prodocs.lceda.cn/cn/api/guide/cli.html)，使用 V4.1.70+ 桌面版。将可执行文件加入 PATH 或设置 `EDAGIT_EDA_CLI` 为绝对路径，用 `edagit doctor` 检查可用性。打开目标工程、保存并激活目标 PCB 后执行 `edagit check HEAD --drc`。仅对路径唯一匹配的实时会话调用 [PCB DRC](https://prodocs.lceda.cn/cn/api/reference/pro-api.pcb_drc.check_1.html)。历史副本、无客户端或无有效返回时显示 SKIPPED，此时退出码只反映离线门禁。多板工程请逐板确认。
5. **模型解释**。默认无密钥时输出离线摘要。配置兼容接口后，在线模式会把部分器件、网络、规则及检查结果发往指定服务。仅在获准发送工程信息时启用。需要完全离线时加 `--offline`。使用 `pnpm verify:model` 可在固定样例上保存待复核记录，见[验证方法](docs/ACCEPTANCE.md#二多模型兼容性验证记录)。

## 当前边界

支持 V3 文件夹工程中的 `.esch2`、`.epcb2`、`.ecfg` 和部分 `.epan2` 记录。旧版 `.eprj2`、`.epro2` 请先转换。多板工程请在工作台选板，无法关联的图页不自动挂载。未选板的 CLI 汇总可能合并相同位号，禁止直接多板回滚。总线展开和层次复用尚不完整。回滚写入前会重新解析候选 V3 日志并保存撤销备份，跨文件写入仍可能被中断。离线检查不能替代客户端 DRC，发版包只包含审查材料。
