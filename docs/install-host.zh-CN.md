## 已配对手机直接加入并发言

主机只要确认一次指定手机。之后，从手机选中主机 →「原生协作」→「协作发言」，不必逐个会话跑 `/pocket share`，手机离开不影响电脑终端。仅这台手机获得权限，不是同账号的所有设备。手机推荐使用 OMP Pocket v0.6.0-beta.4（新增本机主机备注）；自建公网中继不需要为了安装插件重新部署。

### Linux / WSL 一行升级主机插件

需要独立版 OMP 19.4.9。用平时运行 OMP 的普通用户执行：

```bash
(f=$(mktemp) && trap 'rm -f -- "$f"' EXIT && curl -q -fsSL --proto '=https' --proto-redir '=https' -o "$f" https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.4/install-omp-pocket.sh && bash "$f")
```

安装脚本不会主动停止现有 daemon、退出账号或修改 OMP 全局配置。运行中的 beta.3 daemon 不会自动切换；请等现有服务按原方式正常退出或下次正常维护后，再运行新版插件。重新打开 OMP 后，使用本地终端命令管理：

1. 确认 `/pocket status` 显示主机在线；需要时用 `/pocket login https://你的中继`，会复用同一中继的登录和配对。
2. `/pocket auto on` 选择并确认一台已经连接过的手机。只做一次。无需给每个会话再授权。
3. 对要自动共享的 OMP 进程，用 `/pocket auto launch` 显示的命令在普通终端启动。想继续同目录最近会话可在该命令末尾加 `-- --continue`。不改启动前的私有会话；没有加载共享的旧进程也不会自动出现。共享启动后的会话切换仍使用共享设置；处理私有项目请退出该进程并使用普通 `omp`。
4. `/pocket auto off` 撤销自动权限，不停止桌面进程；之前手工授权的会话不变。

自动协作仅在兼容的账号制中继启用，两端由中继验证为同一账号，还要匹配指定手机的配对密钥。不比较或互传密码；匿名、无法证明账号或更换密钥的设备不能自动访问。

不展示磁盘上的所有历史，不会远程接管或启动其他终端。手机原生协作仍只接收加入后的内容和发送普通文本；旧的 Goal 入口不改变。

安装器在不覆盖已有文件的前提下，提供 `~/.local/bin/omp-pocket` 作为启动捷径（若该目录在 PATH 上，直接用 `omp-pocket`；继续同目录最近会话用 `omp-pocket --continue`）。没有改 shell 配置；该捷径不可用则在 OMP 里用 `/pocket auto launch` 查看完整命令。
