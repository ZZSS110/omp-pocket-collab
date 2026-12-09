## 自动协作诊断

`/pocket auto status` 现在会区分：所选手机未连接、连着的是另一条手机身份、配对指纹变了、同账号验证没通过、验证通过但没有可加入的会话，以及读取会话目录失败。状态只在主机本机显示，不会发送到远程会话列表，也不改变授权边界。

**先做最简单的一步：**从手机新版 OMP Pocket 的「设置 → 手机身份」查看设备 ID 和指纹。和主机 `/pocket auto status` 显示的那条比较。只有不匹配时，才用 `/pocket auto on` 重新选当前手机；不要按设备名称猜，也不用退出账号或删除配对。

### 可选：升级主机诊断

手机身份页面本身不要求更新主机。只有仍需进一步分辨问题时，才升级本主机插件（Linux/WSL、官方独立版 OMP 19.4.9）：

```bash
(f=$(mktemp) && trap 'rm -f -- "$f"' EXIT && curl -q -fsSL --proto '=https' --proto-redir '=https' -o "$f" https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.5/install-omp-pocket.sh && bash "$f")
```

安装不会停止正在运行的旧 daemon。等它按正常维护方式退出后，在 OMP 用 `/pocket login` 启动新版后台，保留原账号。旧后台仍运行时只能看到旧诊断。新旧版都不需要修改公网中继。

已用独立版 OMP 安装和本机测试验证，未连你的实际中继或实体手机。
