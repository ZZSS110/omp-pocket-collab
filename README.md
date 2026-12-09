# OMP Pocket v0.6.0-beta.7

主机插件新增 `/pocket logout`。在这台电脑的 OMP 中执行，按提示输入 `LOGOUT` 确认。它会断开这台主机的中继连接，清除本机登录凭证和已签发的 Pocket 手机共享、自动协作及历史授权；不会关闭本机 OMP 会话、删除历史、注销账号或永久撤销设备。手机 App 无需更新。

这次退出是本机操作，已验证后台在中继网络不可用时也能完成。要重新连接同一个中继，在电脑上执行 `/pocket login`；需要时重新用 `/pocket auto on` 选择手机。

Linux / WSL（OMP 独立版 19.4.9）：

```bash
(f=$(mktemp) && trap 'rm -f -- "$f"' EXIT && curl -q -fsSL --proto '=https' --proto-redir '=https' -o "$f" https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.7/install-omp-pocket.sh && bash "$f")
```

安装不会强制关停旧后台。若提示后台版本不支持，等旧后台正常退出，再在载入新版插件的 OMP 里用 `/pocket login` 启动。命令不会为了退出而自动启动一个已停止的后台。
