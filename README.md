# OMP Pocket 主机插件 · 0.6.0-beta.19

用手机加入电脑上正在运行的原生 OMP 协作会话。手机退出，电脑继续；想留下一段对话在手机上看，也可以单独保存只读快照。服务器只安装一个 OMP Pocket 插件，不需要再安装 OMP Mobile、Node.js 或新的中继。

## 一次配置，日常使用

首次在打算用来新建会话的目录运行 `/pocket setup`，核对手机指纹。按需在向导中确认工作区、普通历史读取和原目录续接。之后这部手机选择主机就会加载会话。更换手机需要重新确认身份和权限。已有手机无需反复运行 `/pocket auto on`。

使用 Linux 默认插件目录和 Bash 时，如果希望新终端里的 `omp` 自动共享，可在确认安装路径后将下行加入自己的 `~/.bashrc`。

```bash
[[ -r "$HOME/.omp/plugins/node_modules/omp-pocket/omp-pocket-plugin/interactive.bash" ]] && source "$HOME/.omp/plugins/node_modules/omp-pocket/omp-pocket-plugin/interactive.bash"
```

此设置只影响交互终端的 `omp`、`omp -c`、`omp --continue` 和 `omp --model NAME`。手机可同时加入在线房间。用 `omp-private` 跳过自动协作，保存到默认历史库的普通记录仍受已授予的历史权限管理。已启动的旧会话须在原终端开启协作。主机重启后，首次使用协作启动器可尝试唤醒已配对的后台。

## 会话列表

配套 beta.19 客户端支持在会话菜单中重命名和置顶，仅保存到当前手机的本地加密存储。授权未变化时，原生在线房间和它的历史记录使用同一个显示标识，重连后可保留名称。显示标识不能用于获得读取或写入权限。手机会检查每个房间是否已接入新版命令。升级之前已启动的终端请在完成当前任务后正常退出，在原目录用 `omp -c` 继续，再刷新手机列表。

## 在线协作与手机交接

在向导核对手机后，可输入 `COMMANDS` 授权它在支持此功能的新协作房间管理 Goal 和模型。撤销自动协作会让这份权限一起失效。普通消息、只读加入和命令授权相互独立。在线会话中输入 `/` 查看当前命令。`/goal show`、`/goal set 目标`、`/goal pause`、`/goal resume`、`/goal drop` 和 `/model` 使用主机接口。`/goal budget 数值`、`/goal budget off`、`/autoresearch`、`/autoresearch 研究方向` 和 `/autoresearch off` 仅准备桌面草稿，须在电脑确认并回车，不会覆盖已有输入。

手机托管的会话可用 `/desktop` 释放发言权。在电脑的授权工作区打开 `/pocket desktop`，从对应记录取得本机发言权。电脑也能向手机发出交接邀请。托管会话同一时间只有一端能写入，原生 Collab 支持同时发言。

## 安装或更新

这是本地测试版。解压匹配的主机包，在普通终端运行 `omp plugin install "$PWD/omp-pocket"`，再用 `omp plugin list` 核对版本。更新前先结束 Pocket 专用任务并按配套说明停止旧版 Pocket 后台，再运行 `omp plugin uninstall omp-pocket`。保留现有登录和会话数据。只安装一个 Pocket 插件。

## 第一次连接

1. 安装后重新打开普通 `omp`，在电脑的主会话输入 **`/pocket setup`**。也可写成 `/pocket setup https://relay.example.org`。已有的 HTTPS 中继可以继续使用。账号、密码按本地提示填写，不要写进命令。
2. 手机登录**同一个中继和账号**，在电脑列表选择新的 **OMP Pocket** 主机。回到服务器核对手机指纹；只有你选定并确认的这部手机会获得权限。同账号其他设备不会一起获得权限。
3. 在引导中可选择创建快捷方式。之后在项目目录的普通终端运行 `~/.local/bin/omp-pocket`，再从手机的协作会话列表加入。若跳过快捷方式，复制 `/pocket auto launch` 显示的完整启动命令即可，无需修改 PATH。

**从较早的 Pocket 或独立 Mobile 过来？** 此版使用自己的私有主机目录与设备身份；它不会复制旧 Mobile 的登录、手机授权或历史，也不会停止、替换独立 Mobile。首次需要在 Pocket 重新登录并核对新主机。若旧版 **Pocket** 仍运行，先按旧版 Pocket 的方式正常退出后再设置；请勿为了安装 Pocket 而关闭独立 Mobile。新主机设置完成后，重跑 `/pocket setup` 复用此主机，不会自动扩大已有授权。手机若还是旧 APK，只能使用它已经支持的功能，不能因此获得新版内置 Mobile 页面。

## 直接继续服务器会话

在要开放的项目目录启动 OMP，使用 `/pocket setup https://relay.example.org` 配对控制手机。运行 `/pocket history on` 开放桌面历史读取。如果还没有授权工作区，用 `/pocket workspace mobile` 设置当前目录和别名。再运行 `/pocket workspace mobile resume on`，在服务器终端逐键输入 `MOBILE RESUME` 确认。用 `/pocket workspace mobile resume status` 查看授权，`/pocket workspace mobile off` 撤销整个手机工作区授权并停止相应的 Pocket 工作进程。

要允许这部手机在不同项目的原始目录续接，在本机运行 `/pocket workspace mobile resume all` 并按提示确认。新建仍限于已授权的单一目录。手机选中主机后自动读取普通会话目录，按在线和离线分组。点击确认后沿用原文件、ID 和模型上下文，发送的新消息写入原会话。只支持默认会话库中可核实的 v3 文件和已授权的原目录，最多 16384 条树记录，排除占用中、结构不兼容或被更改的文件。续接使用禁用工具的进程，不会恢复旧终端任务。只查看时请用历史列表。手机可在授权工作区新建会话，电脑可用 `/pocket desktop` 打开和交接写入权。

需要两端共同发言时，用 `~/.local/bin/omp-pocket` 启动共享桌面会话，在手机选择可发言的在线房间。普通未共享的活跃进程无法远程加入，请先在桌面主动共享或正常退出后再续接。独立 OMP Mobile 主机及只读快照不支持此续接方式。

## 会话与快照

| 想做什么 | 怎么用 |
|---|---|
| 手机和电脑一起说话 | 从手机加入已授权的原生 Collab 房间。可读范围是当前分支、最近一次 `/clear` 后的已提交用户/助手文字，不是所有分支与工具输出。主机 1 人、手机加入后 2 人是正常的。 |
| 把这次对话留给手机以后看 | 在 `/pocket setup` 中给选定手机单独开放**内置 Mobile 只读**；它不是协作发言权限。在想保存的电脑主会话输入 `/pocket mobile save` 并确认。手机打开该主机的「Mobile 记录（只读）」阅读。这里只列当前主机在这次授权下主动保存给这部手机的文字；不会导入原版 Mobile 历史或列出主机上已有的所有会话。快照不会随桌面对话更新，也不能输入。 |
| 看已结束 OMP 会话的历史 | 这是另一项只读权限，独立使用 `/pocket history on`。不会自动恢复、分叉或接管已停止的进程，也不意味着能读取独立 Mobile 的旧数据；旧数据请从原来的 Mobile 入口访问。 |

引导中打开内置 Mobile 时可以跳过保存；输入 `/pocket mobile off` 可关掉手机的这项读取权限。不要把历史开启或同账号登录当作远程切模型、设置目标、工具审批或 shell 权限；这些操作不由该只读入口提供。

**排查：** `/pocket status` 查看主机和中继，`/pocket auto status` 核对选定手机；`/pocket auto off` 撤销原生协作持续授权，`/pocket logout` 本机退出。快捷方式可用 `/pocket auto shortcut` 单独创建，不覆盖已有同名文件。

本插件沿用 OMP 的本机设置和基于能力的检查，不按 OMP 版本号拦截。Linux 独立版、协作接口、主机归属或权限无法验证时，会安全停止；这不影响继续用普通 `omp` 在本地工作。本地自动化验收不等同于你的实体手机和中继已通过端到端验收。

---

# OMP Pocket host plugin · 0.6.0-beta.19

Join the same live native OMP Collab room from your phone without taking over the desktop. A read-only Mobile snapshot is different: it lets the selected phone read text saved by the host, but cannot wake the session, send input or change its model.

**Install or update.** Extract the matching local preview archive. Run `omp plugin install "$PWD/omp-pocket"` and verify with `omp plugin list`. For an upgrade, first stop the previous Pocket host as described in the accompanying notes, then run `omp plugin uninstall omp-pocket`. Preserve account and session data.

**Connect.** Reopen ordinary OMP. In its local main session run **`/pocket setup`**, optionally followed by the HTTPS relay origin. Keep passwords out of command text; use the masked local prompt. On the phone, sign in to the same relay/account and select the new **OMP Pocket** computer. Confirm its phone fingerprint on the host. Only the selected device receives the access you approve. You can optionally create the shortcut; for future shared work, start `~/.local/bin/omp-pocket` in your project. If you skip it, copy the command from `/pocket auto launch`. Leaving a live room on the phone does not terminate the desktop.

**Upgrade and coexistence.** This host has a private store and its own identity. It does not adopt the standalone Mobile host, copy old credentials or grants, or import older Mobile history. On first use, sign in and pair again. If a previous **Pocket** host is still running, exit that Pocket host normally before retrying. Do not stop standalone Mobile on Pocket's behalf. Repeat setup reuses the verified Pocket owner and does not widen existing rights by default. Older APKs cannot display features they do not implement.

**Keep the three permissions separate:**

* Native Collab is the live, shared conversation. A permitted phone can read committed user/assistant text on the current branch since its last clear. The host counts as one participant; one joined phone makes two. Tools, hidden content and sibling branches are not part of that text view.
* Built-in Mobile history is **read-only and opt-in** for the selected phone. Use the optional Mobile step in setup. In a local desktop main session, use `/pocket mobile save` and confirm to save the current visible branch text. In a compatible APK, open **Mobile 记录（只读）** on that computer to read the explicitly saved snapshot. Only snapshots explicitly saved by this owner for this phone under the current grant are listed; existing daemon workers, caches, and standalone Mobile history are not imported. The standalone Mobile host keeps its original entry. A snapshot is neither a live worker nor a recovery command. Use `/pocket mobile off` to revoke this read path.
* Reading eligible saved OMP history separately requires `/pocket history on`. None of these read grants provides a shell, model switching, goal setting, tool approvals, takeover, or the ability to restart a dormant session.

For status use `/pocket status` and `/pocket auto status`. Revoke standing native sharing with `/pocket auto off` or log out locally with `/pocket logout`. Runtime compatibility is based on capabilities and host identity checks, not an OMP version-number allowlist. Local automated tests do not certify a physical phone or your relay.

### Optional: phone-created sessions during `/pocket setup`

In the main OMP terminal, run `/pocket setup` from the directory you want to use. An eligible same-account, paired **control** phone can optionally receive a separate workspace permission. Check the directory and device fingerprint in the local terminal, type a phone-visible nickname, then type `MOBILE START`. Press Enter on an empty nickname or Esc to skip. Only the nickname, not the host path, appears on the phone. This step does **not** launch a session; it lets that phone create separate restricted OMP sessions later. Model requests may incur charges. Shell, project tools, Goal and desktop takeover are not granted. Existing authorizations are not replaced. Use `/pocket workspace mobile status` to inspect, or `/pocket workspace mobile off` to revoke. The previous host without this setup capability safely skips this step.

**Reconnect is not takeover.** When the same paired phone reconnects, its previous Pocket connection and its writer seat are retired. Viewing the list or reading the live Pocket-created session does not reclaim a seat or resend a message. Use the explicit writer claim to continue sending. There is no handoff to another phone, another live writer, or a desktop TUI.
