# OMP Pocket 主机插件 · 0.6.0-beta.11

手机和电脑加入**同一个**原生 OMP 协作会话，手机不会接管终端。这个预览版把首次连接合为一条 OMP 命令，不要求换 OMP、换中继或重装手机上的 OMP Pocket。之前已配好的同一部手机不必重新授权。

**1. 安装或更新插件。** 在装有独立 Linux OMP 的服务器上，用普通用户在终端执行（只有对应 GitHub Release 已发布后此地址才可用）：

```sh
curl -fsSL https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.11/install-omp-pocket.sh | bash
```

不需要 Node.js、sudo 或 GitHub 登录。安装器核验固定归档和已注册文件，不会重启 OMP 或改动中继服务。也可以从该 Release 下载两个文件，在同一目录运行 `bash ./install-omp-pocket.sh --asset ./OMP-Pocket-host-plugin-v0.6.0-beta.11.tgz`。用 `omp plugin list` 检查 `omp-pocket@0.6.0-beta.11` 已启用，然后重新打开 OMP。普通 `#host-plugin` 分支和 `omp plugin upgrade` 不一定指向此预览版。

**2. 在电脑的 OMP 里输入一次：**

```text
/pocket setup
```

也可以加自己的 HTTPS 中继地址，如 `/pocket setup https://relay.example.org`。已有登录的直接复用；新用户在本地提示中输入账号及隐藏密码，不要在命令后附密码。手机使用同一中继、同一账号，在「电脑」选择并连接主机，然后回终端按提示核对手机指纹。只有你确认选中的手机后才保存持续授权；同账号其他手机不会一起获得权限。旧的只读或仅实时文字授权不会自动扩大，撤销过的房间也不会因重跑引导而开放。

**3. 在想工作的目录开启新会话：** 若在引导中选择创建快捷方式，在普通终端运行 `~/.local/bin/omp-pocket`，不需要把它加入 PATH。也可以不创建，直接复制引导显示的完整命令。手机通过同账号和加密设备验证后，从首页选择该主机下的协作会话加入。手机退出不结束桌面会话；原先未共享的会话不会被自动接管。

### 如果中途退出

- Esc 会停在当前步骤。已完成的登录或之前已明确同意的授权会保留；再输入 `/pocket setup` 接着设置。已存在的同名文件不会被替换。
- `/pocket status` 看主机和中继；`/pocket auto status` 看当前手机与实际连接状态。手机显示新的设备指纹时不会被静默替换；先核对，再用 `/pocket auto on` 显式更换。
- `/pocket auto launch` 再次显示完整命令；`/pocket auto shortcut` 单独创建可选快捷方式；`/pocket auto off` 撤销这部手机的持续权限；`/pocket logout` 本机退出。

### 可见范围与兼容性

引导不新增远程命令、审批或归档权限。首次授权的手机只能在允许的协作会话读取当前分支最近一次 `/clear` 后的已提交用户/助手文字（至多 64 条，长内容可能截断），并发普通消息。不是所有分支、完整存档或工具卡。查看已结束会话的历史档案仍需独立的 `/pocket history on`。

启动器沿用 beta.10 的能力检查，不设 OMP 版本号白名单；尊重已禁用插件、关闭/只读/外部中继设置。在官方独立 Linux OMP 19.4.9、19.4.10、19.4.11 上测试安装与本地设置；这不等于已验收实际手机到用户中继的端到端连接。
