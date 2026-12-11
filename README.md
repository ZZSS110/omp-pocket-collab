# OMP Pocket 主机插件 · 0.6.0-beta.12

用手机加入电脑上正在运行的原生 OMP 协作会话。手机退出，电脑继续；想留下一段对话在手机上看，也可以单独保存只读快照。服务器只安装一个 OMP Pocket 插件，不需要再安装 OMP Mobile、Node.js 或新的中继。

## 安装或更新

在 Linux/WSL 服务器的普通终端运行（不是 OMP 聊天框；此固定链接在对应 Release 发布后生效）：

```sh
curl -fsSL https://github.com/ZZSS110/omp-pocket-collab/releases/download/v0.6.0-beta.12/install-omp-pocket.sh | bash
```

不需要 sudo 或 GitHub 登录。离线安装：从同一 Release 下载脚本和插件，在同一目录运行 `bash ./install-omp-pocket.sh --asset ./OMP-Pocket-host-plugin-v0.6.0-beta.12.tgz`。安装器校验归档以及 OMP 最终注册的文件，不启停服务；`omp plugin list` 应只有一个已启用的 `omp-pocket@0.6.0-beta.12`。普通 `#host-plugin` 更新源不一定指向此预览。

## 第一次连接

1. 安装后重新打开普通 `omp`，在电脑的主会话输入 **`/pocket setup`**。也可写成 `/pocket setup https://relay.example.org`。已有的 HTTPS 中继可以继续使用。账号、密码按本地提示填写，不要写进命令。
2. 手机登录**同一个中继和账号**，在电脑列表选择新的 **OMP Pocket** 主机。回到服务器核对手机指纹；只有你选定并确认的这部手机会获得权限。同账号其他设备不会一起获得权限。
3. 在引导中可选择创建快捷方式。之后在项目目录的普通终端运行 `~/.local/bin/omp-pocket`，再从手机的协作会话列表加入。若跳过快捷方式，复制 `/pocket auto launch` 显示的完整启动命令即可，无需修改 PATH。

**从较早的 Pocket 或独立 Mobile 过来？** 此版使用自己的私有主机目录与设备身份；它不会复制旧 Mobile 的登录、手机授权或历史，也不会停止、替换独立 Mobile。首次需要在 Pocket 重新登录并核对新主机。若旧版 **Pocket** 仍运行，先按旧版 Pocket 的方式正常退出后再设置；请勿为了安装 Pocket 而关闭独立 Mobile。新主机设置完成后，重跑 `/pocket setup` 复用此主机，不会自动扩大已有授权。手机若还是旧 APK，只能使用它已经支持的功能，不能因此获得新版内置 Mobile 页面。

## 三种记录，不是一回事

| 想做什么 | 怎么用 |
|---|---|
| 手机和电脑一起说话 | 从手机加入已授权的原生 Collab 房间。可读范围是当前分支、最近一次 `/clear` 后的已提交用户/助手文字，不是所有分支与工具输出。主机 1 人、手机加入后 2 人是正常的。 |
| 把这次对话留给手机以后看 | 在 `/pocket setup` 中给选定手机单独开放**内置 Mobile 只读**；它不是协作发言权限。在想保存的电脑主会话输入 `/pocket mobile save` 并确认。手机打开该主机的「Mobile 记录（只读）」阅读。这里只列当前主机在这次授权下主动保存给这部手机的文字；不会导入原版 Mobile 历史或列出主机上已有的所有会话。快照不会随桌面对话更新，也不能输入。 |
| 看已结束 OMP 会话的历史 | 这是另一项只读权限，独立使用 `/pocket history on`。不会自动恢复、分叉或接管已停止的进程，也不意味着能读取独立 Mobile 的旧数据；旧数据请从原来的 Mobile 入口访问。 |

引导中打开内置 Mobile 时可以跳过保存；输入 `/pocket mobile off` 可关掉手机的这项读取权限。不要把历史开启或同账号登录当作远程切模型、设置目标、工具审批或 shell 权限；这些操作不由该只读入口提供。

**排查：** `/pocket status` 查看主机和中继，`/pocket auto status` 核对选定手机；`/pocket auto off` 撤销原生协作持续授权，`/pocket logout` 本机退出。快捷方式可用 `/pocket auto shortcut` 单独创建，不覆盖已有同名文件。

本插件沿用 OMP 的本机设置和基于能力的检查，不按 OMP 版本号拦截。Linux 独立版、协作接口、主机归属或权限无法验证时，会安全停止；这不影响继续用普通 `omp` 在本地工作。本地自动化验收不等同于你的实体手机和中继已通过端到端验收。

---

# OMP Pocket host plugin · 0.6.0-beta.12

Join the same live native OMP Collab room from your phone without taking over the desktop. A read-only Mobile snapshot is different: it lets the selected phone read text saved by the host, but cannot wake the session, send input or change its model.

**Install or update.** Use the pinned `curl` command at the top of this page in an ordinary Linux/WSL shell, as the user who runs the standalone OMP executable. The URL becomes available when that release is published. Alternatively download its installer and matching archive and run:

```sh
bash ./install-omp-pocket.sh --asset ./OMP-Pocket-host-plugin-v0.6.0-beta.12.tgz
```

No system Node, sudo, GitHub sign-in, second Mobile plugin or replacement relay is required. The installer verifies both the downloaded archive and OMP's installed files; it does not restart OMP or launch a service. Check `omp plugin list` for one enabled `omp-pocket@0.6.0-beta.12`. The standard `#host-plugin` feed need not point at a preview.

**Connect.** Reopen ordinary OMP. In its local main session run **`/pocket setup`**, optionally followed by the HTTPS relay origin. Keep passwords out of command text; use the masked local prompt. On the phone, sign in to the same relay/account and select the new **OMP Pocket** computer. Confirm its phone fingerprint on the host. Only the selected device receives the access you approve. You can optionally create the shortcut; for future shared work, start `~/.local/bin/omp-pocket` in your project. If you skip it, copy the command from `/pocket auto launch`. Leaving a live room on the phone does not terminate the desktop.

**Upgrade and coexistence.** This host has a private store and its own identity. It does not adopt the standalone Mobile host, copy old credentials or grants, or import older Mobile history. On first use, sign in and pair again. If a previous **Pocket** host is still running, exit that Pocket host normally before retrying. Do not stop standalone Mobile on Pocket's behalf. Repeat setup reuses the verified Pocket owner and does not widen existing rights by default. Older APKs cannot display features they do not implement.

**Keep the three permissions separate:**

* Native Collab is the live, shared conversation. A permitted phone can read committed user/assistant text on the current branch since its last clear. The host counts as one participant; one joined phone makes two. Tools, hidden content and sibling branches are not part of that text view.
* Built-in Mobile history is **read-only and opt-in** for the selected phone. Use the optional Mobile step in setup. In a local desktop main session, use `/pocket mobile save` and confirm to save the current visible branch text. In a compatible APK, open **Mobile 记录（只读）** on that computer to read the explicitly saved snapshot. Only snapshots explicitly saved by this owner for this phone under the current grant are listed; existing daemon workers, caches, and standalone Mobile history are not imported. The standalone Mobile host keeps its original entry. A snapshot is neither a live worker nor a recovery command. Use `/pocket mobile off` to revoke this read path.
* Reading eligible saved OMP history separately requires `/pocket history on`. None of these read grants provides a shell, model switching, goal setting, tool approvals, takeover, or the ability to restart a dormant session.

For status use `/pocket status` and `/pocket auto status`. Revoke standing native sharing with `/pocket auto off` or log out locally with `/pocket logout`. Runtime compatibility is based on capabilities and host identity checks, not an OMP version-number allowlist. Local automated tests do not certify a physical phone or your relay.
