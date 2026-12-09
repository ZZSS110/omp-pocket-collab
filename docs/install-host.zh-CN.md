# OMP Pocket 主机插件

Linux / WSL，需要独立版 OMP 19.4.9。以普通用户运行：

```bash
(f=$(mktemp) && trap 'rm -f -- "$f"' EXIT && curl -q -fsSL --proto '=https' --proto-redir '=https' -o "$f" https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.3/install-omp-pocket.sh && bash "$f")
```

无需 GitHub 登录、gh、sudo、Node 或 clone。脚本校验固定插件的 SHA-256 后安装，不改现有中继、账号或会话。重新打开 OMP，再运行 `/pocket login https://你的中继地址`。Android APP 不在这次发布范围。
