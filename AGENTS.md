# 知页版本与回归检查

- 开工先读 `CHANGELOG.md` 及目标功能的现有测试，核对当前分支、工作区改动和最近的版本标签。以最新代码及已确认的产品决策为准，避免从旧快照整份覆盖文件。若有意撤下旧功能，明确记录原因和影响。
- 每次更新桌面版本，都在同一提交中同步 `desktop/StudyReview.Desktop.csproj` 和 `CHANGELOG.md`。在顶部按 `## vX.Y.Z · YYYY-MM-DD` 新增实际变化、升级影响和 `**回归检查**`，保留之前的条目。不要为跳过的版本补造发布历史。
- 对照上一版本检查仍应保留的功能，给修复和新行为补回归用例。发版前运行全部 `desktop/tests/*.test.mjs` 与 `desktop/build.ps1`，桌面交互变更用 `python -X utf8 desktop/tests/workspace-smoke.py <打包后的程序路径>` 在临时库验证，记录未能验证的项目。
- 按 [README 的发布流程](README.md#发布-windows-更新) 执行。打标前运行 `node .github/scripts/check-version.mjs`，附注标签使用本版记录中的用户说明，打标后再加实际版本参数核对。推送时检查远端主线和标签，避免重写已有版本。核实草稿状态和四个附件，公开发布需单独确认。
