# 在 Cindy 中使用 AReaL Harness

[English](README.md)

使用本机 [AReaL Harness](https://github.com/areal-project/AReaL-Harness) 和 Cindy 已配置的 OpenAI Chat Completions 连接执行任务。需要 Cindy 0.1.166 或更高版本。

1. 用 `brew install areal-project/tap/areal` 安装完整 CLI，或使用[发布页安装器](https://github.com/areal-project/AReaL-Harness/releases/tag/v0.1.31)。请选择 0.1.31 或更高稳定版，保留 `bin/areal` 与 `libexec/areal` 的相对目录结构。Apple 芯片 Mac 需 macOS 15+ 和 Command Line Tools。Linux x86_64 需 glibc 2.35+，受限运行还需 Bubblewrap 和用户命名空间。
2. 在自己的 Cindy 用户配置中安装插件，到**设置 → 插件 → AReaL Harness** 检查版本。插件检查 PATH 中的绝对目录、`~/.local/bin` 和常见 Homebrew 目录。修改启动环境后需重启 Cindy。插件不会自动下载安装。
3. 新建本机任务，在兼容的模型旁选择 **AReaL Harness**。CLI 可读写项目文件、执行命令。新建与恢复时都先进入询问模式，计划模式只读。Cindy 可另外应用自己的审批策略。暂不支持跨机工作区、访客执行、运行中插话或独立供应商登录。

## 命令环境

CLI 使用会话独立的 `HOME`，保留 Cindy 的 `LANG`、`LC_ALL`，从 `PATH` 中选用存在的绝对目录并补充系统目录。工作区内的目录和指向其中的符号链接会被排除。依赖 shell 启动脚本、其他环境变量或用户主目录的版本管理器，可能需要将实际工具目录加入 Cindy 的启动路径。共享 Homebrew 安装仅支持 `/opt/homebrew`、`/usr/local` 和 `/home/linuxbrew/.linuxbrew`，其他用户拥有的文件和目录不得允许组或公众写入。

## 会话数据

每个任务独占一个 `areal acp` 进程。Cindy 提供本地代理的短期口令，生成的连接文件只记录凭据变量名。恢复时即使模型同名，插件也会重新绑定本次连接。

插件必须安装在 Cindy 当前数据所有者的 `cindy-brain` 目录中。会话历史保存在插件包外的 `owners/<所有者标识>/areal-acp/<命名空间>`。无法识别安装位置、工作区不符或会话正在使用时拒绝恢复。关闭任务或卸载插件后，历史可能保留在本机。如需永久清除，先停止所有 AReaL 任务，再仅删除目标 Cindy 用户下本插件的状态目录。清除后无法续接原会话。

## 开发验证

在仓库根目录运行 `node --test .tests/areal-acp.test.mjs`。将 `AREAL_E2E_BINARY` 设为完整包内 `bin/areal` 的绝对路径，可同时用本地模拟模型验证真实 CLI。此项需要 Python 3，无需真实模型凭据。

图标取自 [AReaL Harness](https://github.com/areal-project/AReaL-Harness/blob/v0.1.31/clients/gui/app/assets/icon.icns) 的 128 像素资源，采用 Apache-2.0 许可。
