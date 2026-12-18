# `edagit` GitHub Action PR 门禁使用指南

将 [.github/workflows/edagit-pr-guard.yml](../.github/workflows/edagit-pr-guard.yml) 复制到你的硬件仓库，并修改以下两个环境变量即可开箱使用：

```yaml
env:
  EDA_PROJECT_DIR: projects/your_board     # 你的 .eprj3 工程目录
  EDA_POLICY_FILE: projects/your_board/eda-guard.yaml
```

### 每次提交 Pull Request 时自动执行：
1. **无头语义 Diff**：在 Linux CI 容器中直接解析 `.eprj3`（无需安装桌面客户端），对比目标分支与当前 PR 分支的器件、网表与规则差异；
2. **保护区与电气红线门禁**：按 `eda-guard.yaml` 自动拦截保护区越界改动、新增悬空网络或静默放宽 DRC 规则；
3. **自动发表 PR Review 评论**：把人话版 Markdown 变更单与门禁结果直接评论到 PR 页面；
4. **上传单文件可视化 HTML 报告**：自动归档红删绿增 2D 叠加对比图作为 Workflow Artifact 供审图人下载查看。
