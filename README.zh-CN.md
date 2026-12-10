# OMP Pocket

[English](README.md) · 简体中文

在 Android 手机上加入同一个正在运行的 [Oh My Pi（OMP）](https://github.com/can1357/oh-my-pi) 会话，主机端照常使用，不接管终端。本仓库是公开的主机插件，不用换成 OMP 的分支版本。

## 安装主机插件

在 Linux 或 WSL 主机的**普通终端**运行。此版本适用于官方独立版 OMP **19.4.9**，使用 OMP 自带的运行时，不需要另装 Node.js。

```bash
omp plugin install 'https://github.com/ZZSS110/omp-pocket-collab.git#host-plugin'
```

主机不用登录 GitHub。之前通过本地压缩包安装的主机也用这条命令切换到 Git 更新源。装完重新打开 OMP。[主机 Release 和可选安装脚本](https://github.com/ZZSS110/omp-pocket-collab/releases/tag/v0.6.0-beta.8)。

## 连接手机

1. 在 OMP 中运行 `/pocket login https://你的中继地址`，填兼容的 HTTPS 中继。已配置过地址可直接用 `/pocket login`。账号密码只在提示框中输入。
2. 打开 [OMP Pocket Android](https://github.com/ZZSS110/omp-pocket/releases/tag/v0.6.0-beta.7)（Android 12 及以上，下载 APK 需要该 GitHub 仓库的访问权限）。登录同一中继和账号，选中这台主机。
3. 回到 OMP，运行 `/pocket auto on`，选择并确认这台手机。

**实时协作：** 在项目目录用 `omp-pocket` 启动新会话，再从手机首页加入。原生 Git 安装不创建这个快捷命令；如果没有，在 OMP 中运行 `/pocket auto launch`，把显示的命令复制到项目目录的终端运行。启动器要求官方独立版 OMP 19.4.9。已用普通 `omp` 打开的会话不会因配对自动公开。

**查看历史：** 在主机执行 `/pocket history on`，确认授权给选定的手机，再在 App 中打开「历史会话」。不用先开实时会话。只读默认 OMP 历史库（`~/.omp/agent/sessions`）中符合条件的会话，不支持自定义存储布局。

## 更新和退出

```bash
omp plugin upgrade omp-pocket
```

更新后重新打开 OMP 加载新版。更新不会自动重启当前会话。用 `/pocket status` 查看主机状态，用 `/pocket logout` 断开本机中继并撤销这台主机的 Pocket 手机访问，不会关闭本机 OMP 会话。

## 许可证和上游

[Apache-2.0](LICENSE) · [第三方声明](NOTICE)。本项目基于 [OMP Mobile](https://github.com/Rinai-R/omp-mobile) 开发。上游的 `/mobile` 说明适用于上游插件，不是 OMP Pocket 的安装指南。
