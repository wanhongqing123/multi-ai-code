# 产品主分支与 Codex 版本管理

## 两个产品，两条主分支

| 产品 | 唯一远端开发主分支 | 发布标签格式 |
| --- | --- | --- |
| Multi-AI Code | `multiaicode/main`（仓库默认分支） | `multiaicode-vX.Y.Z` |
| MaiStudio | `maistudio/main` | `maistudio-vX.Y.Z` |

- 本地可以开临时分支或独立工作树。同步到远端时，只更新对应产品的主分支。
  不推送临时分支，不为版本号另开远端分支。共享修复在各自的主分支上分别适配和验证。
- 推送前先拉取远端变更，保留其他人的提交。发生分叉时先整合并复验，禁止用强推覆盖。
- 旧工作区首次迁移时，先核对本地提交和未提交改动。将本地 `main` 改名为 `multiaicode/main`，
  将 `refactor/3.0` 改名为 `maistudio/main`，分别跟踪同名远端分支。不要重新推送旧名称。
  用 `git remote set-head origin -a` 刷新本地默认分支引用。

## 按产品锁定 Codex

`third_party/aicli/codex` 的定制开发分支为 `multi-ai/im-bridge`。
每条产品主分支分别记录使用的子模块提交，允许版本不同。日常同步应检出父仓记录的提交，
不用 `git submodule update --remote` 自动追随子仓分支头。切换产品前先保存本地改动。

- Multi-AI Code 以父仓记录的子模块提交作为内核源码。构建时另核对该产品的补丁和产物清单。
- MaiStudio 以 `scripts/build-studio-codex.mjs` 固定的上游提交和版本构建。
  子模块可提供 Git 对象，工作目录中的定制代码不会自动进入 MaiStudio。
- 仅在有明确升级任务时修改对应产品的版本。需要变更定制代码时，在子仓独立完成，
  先将提交推至子仓 `multi-ai/im-bridge` 并确认可获取，再更新目标产品的父仓指针。
  共享改动和分支改名都不应顺带改变另一产品的内核版本。

在目标产品的干净工作区同步后，用最后两条命令核对固定提交。

```bash
git fetch origin
git pull --ff-only
git submodule update --init --checkout -- third_party/aicli/codex
git submodule status -- third_party/aicli/codex
git rev-parse HEAD:third_party/aicli/codex
git -C third_party/aicli/codex rev-parse HEAD
```

最后两条命令输出应一致。发版时还要核对安装包内的 Codex 版本和源码提交。

## 发布检查

先将实际构建提交推到对应的远端主分支，再为该提交创建产品版本标签。
发布前核对远端主分支包含构建提交、远端标签指向该提交，且两端验收报告中的构建提交一致。
只推送标签会导致主分支落后。后续文档提交可以位于标签之后，已发布标签保持不动。

以下示例检查 MaiStudio 7.0.8。其他版本请替换产品分支、标签和来自构建记录的提交号。

```bash
git fetch origin --tags
build=bbfe247a923476dab8ddc4b5ba9a885ad1761b0d
git merge-base --is-ancestor "$build" origin/maistudio/main &&
  test "$(git rev-parse 'maistudio-v7.0.8^{commit}')" = "$build"
```
