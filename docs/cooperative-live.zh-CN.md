# 实时协作：手机加入电脑上正在运行的 OMP

这是基于 [OMP Mobile v0.9.3](https://github.com/Rinai-R/omp-mobile/releases/tag/v0.9.3) 的分支。它保留上游 Android 的机器列表、设备配对和加密中继，在同一台机器下增加独立的「实时协作」会话。点这里进入的始终是**那个仍开在电脑里的 OMP 主进程**：手机收发普通对话，桌面可以继续用，不会交出终端，也不会另起 OMP。

```text
Android 已配对的机器 → 自己的 DSH 兼容中继 → 机器上的 daemon
                                               ↓ 仅该系统用户可访问的 Unix socket
                                        正在运行的 OMP TUI 插件
```

**不是** my.omp.sh 的转发，不用复制每条会话的分享链接，不需要 Tailscale。旧版 OMP Pocket 0.3 的 `#v2` 链接/中继协议与本分支不同，不能把旧域名上的那套服务当作 DSH 中继使用。

## 第一次：机器和手机配对

### 1. 在 OMP 主机安装这一个插件

**官方独立版 OMP 已经包含 Bun，部署主机不需要 Node.js、npm 或另装 Bun。** 保留服务器原有的 Node 版本即可；脚本也不会下载 Android/Expo 依赖。如果 `omp` 来自源码或启动脚本，则会尝试使用 PATH 里已有的 `bun`。

在 Linux / WSL2 的普通用户账号，从原来运行 OMP 的项目目录执行。已经 clone 过就更新原目录，不要重复 clone：

```sh
# 已有公开仓库：
git -C ~/omp-pocket-collab pull --ff-only
# 如果还没 clone，改用：
# git clone https://github.com/ZZSS110/omp-pocket-collab.git ~/omp-pocket-collab

# 只检查是否能加载 daemon，不修改插件、配对或运行中的会话
bash ~/omp-pocket-collab/scripts/install-collab.sh --check

# 要正式切换时，先正常退出原 OMP TUI，再运行：
bash ~/omp-pocket-collab/scripts/install-collab.sh --enable-live
```

脚本会停用原插件而不卸载它，发现任务正在生成就退出，等任务完成后可重跑，再按原启动参数切换 daemon。原有中继和登录文件不改动。最后用 `omp --resume` 打开历史会话选择器。去掉 `--enable-live` 不会扩大现有授权；也可用 `--view-only` 开启只读协作。首次没有运行中的 daemon 时，额外传入 `--relay https://你的中继`。需要只安装或在非交互脚本中执行时可加 `--no-resume`。由 systemd 或自定义服务管理的 daemon 请改其启动配置，不要另外启动一份。

#### 手动安装

在 Linux、WSL2 内部的 Linux 用户目录，或支持 Unix socket 的 macOS，取到**本分支源代码**，在仓库根目录执行：

```sh
omp plugin link .
```

使用官方独立版 OMP 即可。只有明确不用 Bun、改用纯 Node 启动 daemon 时，才需要 Node 22.19+ 和 npm；这条备用路径仅需安装 daemon 依赖：`npm ci --prefix daemon --workspaces=false --omit=dev --ignore-scripts`，无需安装手机端依赖。**安装不会开放任何会话。** 一个包同时注册上游的 `/mobile`（配对/机器管理）和新的 `/mobile-live`（同一进程实时会话）。不要再并行启用原版 npm `omp-mobile` 插件，否则会有两份同名 `/mobile`。先用 `omp plugin list` 核对安装项；若此前用旧 daemon 跑着它自己创建的任务，等任务保存后再更换 daemon，不要直接停掉它。已链接的目录请保留。

首次加载扩展，需正常打开一个新的 OMP 主 TUI。若要延续原来那条已保存对话，在原项目目录 `omp --resume` 选回它。以后手机加入不需要重开会话。不要把 socket 或 host 配置装在公开共享目录。

### 2. 让已配对的手机和 fork daemon 通过**你的**中继连接

已有可用的 DSH 兼容设备配对和这份分支的 daemon？直接在手机机器列表选回原机器。不确定兼容性时，不要覆盖现有网站、占用的端口或部署。**这是一个客户端/主机分支，不包含另一个 DSH 服务端。**

一个不依赖 Tailscale 的明确做法：在 **OMP 主机**上（与运行 OMP 的 Linux 用户相同）从本仓库运行 fork daemon。下面的 HTTPS 地址是占位符，须换成自己的 DSH 中继。daemon 本机端口不应对公网开放：

```sh
bash scripts/host-daemon.sh --host 127.0.0.1 --relay https://relay.example.com --no-qr
```

在第二个终端用自己的账号登录，按交互提示输入密码，不要把密码放在命令行：

```sh
bash scripts/host-daemon.sh relay login '<你的账号邮箱>'
```

在 Android 上安装**本分支的 APK**，进入「添加电脑 → 其他方式 → 自建中继」，填同一 HTTPS 地址，用同一自托管账号登录，选择你的机器。**这个分支的 APK 和官方 APK 是不同包名，不会偷读原版的配对或覆盖原 App**；首次使用分支版时应在分支 App 配对/登录一次。之后可复用同一机器，无需每个会话重新配对。凭据和指纹只在自己的设备间处理；不要公开 daemon 输出、令牌、密码或二维码。

- 如果服务器提供「添加新电脑」的一次性码，按 App 显示用 `/mobile login <码> https://你的域名`。**没有电脑码并不是故障**，用上面的账号登录。
- “This Server does not support pairing” 表示该服务器不提供此类匿名配对，并不表示它一定支持/不支持账号登录；可在 App 的「自建中继」检查实际支持的登录方式。不要把匿名 `/mobile relay` 当作账号登录的必要步骤。
- **还没有中继？** 按 [DSH 固定版本的自托管服务说明](https://github.com/liguobao/ds-harness-remote/blob/66568a349efb566629ebba0f06acc1b6a2346dc3/apps/server/README.zh.md) 获取服务端，在其 `apps/server/`（不是本仓库）将 `.env.example` 复制为私有的 `.env`，设置 `DSH_SERVER_ACCOUNT`、`DSH_SERVER_PASSWORD`、`DSH_SERVER_PUBLIC_URL=https://你的域名`，再执行 `docker compose pull server && docker compose up -d --no-build server`。保持默认回环监听 `127.0.0.1:8080`，通过你自己的 HTTPS 反代接入；给 `/ws/v1/connect` 启用 WebSocket upgrade 并设置足够的读超时（如 120 秒）。不要直接公开 8080，不要覆盖已有网站或把授权请求重定向到别人的域名。普通反代、静态站点或旧 Pocket relay 本身不能认证设备。

### 3. 电脑同意一次，在手机选会话

在**自己的 OMP 交互主 TUI**（不是服务器 shell）输入并确认：

```text
/mobile-live enable
```

这是一个有范围的选择：允许该系统用户下、已加载这个插件的当前及后续主 TUI 被**已配对的手机**发现和加入。如果只想让手机进当前这条会话，用 `/mobile-live on`；仅浏览用 `/mobile-live on view`（长期只读用 `enable view`）。安装插件、扫配对码、直接知道 daemon bearer token 都**不等于**获准进入实时会话。

在手机上打开已配对的机器，在会话列表里选「实时协作」下的对话。桌面的可见用户/助手文字会出现在手机；空闲时可发普通文字，回复会进入同一条历史。**离开**只解除这台手机的参与，电脑会话与其他观察者继续；不会触发接管、终端按键或 daemon 的恢复命令。

| 想做什么 | 怎么做 |
|---|---|
| 手机上暂时不看 | 离开实时会话；不需要停 daemon |
| 看当前 TUI 是否可发现 | `/mobile-live status` |
| 让当前 TUI 立即停止对手机开放 | `/mobile-live off`；电脑照常使用 |
| 撤销长期主机授权 | `/mobile-live disable` |
| 连接中断、切换分支/会话或撤销后 | 回到手机的机器列表重新选择；旧参与凭据不能自动跳到另一条会话 |
| 想发消息，但电脑正在执行或等待审批 | 在电脑处理审批或等空闲再发；不要重复提交显示「结果未知」的那条 |

## 实时协作和上游功能不要混淆

实时页只处理当前对话的有限文字快照与普通用户消息。它不是共享桌面，不列文件、不按键、不接收工具审批，也不是终端管理员。**普通文字仍然可能让 OMP 执行其原有权限允许的工具**。真实模型费用仍按你原 OMP 配置；本项目不会给你一个新的模型账户。退出/杀掉源 TUI 后，手机不能替它后台继续运行。

上游的 daemon 自己创建的会话、herdr 和部分旧列表仍保留原行为；它们**不属于实时入口**。实时功能不可用时应提示未连接/不支持，不应自动落入旧版接管。相同 OMP 会话若在**同一台机器**有可验证一致的会话 ID，机器列表会隐藏旧入口并优先保留实时入口；同名但不同 ID 的两条会话仍各自保留。

## 本机验收（不需要模型密钥）

服务器日常部署只需前面的 `--check`。以下是开发者验证手机和主机源码时使用的完整工具链，**不是服务器安装步骤**。

```sh
npm ci --ignore-scripts
npm run typecheck
# 在真实 Linux/macOS 主机上强制检查实际 Unix 套接字；不可用即失败
OMP_LIVE_REQUIRE_UNIX=1 npm run test:cooperative
```

测试包含两种独立路径：① 实际手机 TS 客户端、daemon 的配对连接授权、插件处理器，在同一测试进程内模拟 IPC 边界；② 同样的流量使用真实的私有 Unix socket。两种都只模拟已认证的设备上下文和 OMP API，不接触外部模型、真实账号或公网中继。沙盒不开放 Unix socket 时，普通模式会**明确跳过**第二种；跳过不代表通过。本次实测结果和未覆盖范围见[验收记录](cooperative-verification.md)；源文件见 [integration/](../integration/)。详细 daemon 接口见 [daemon/COOPERATIVE.md](../daemon/COOPERATIVE.md)，主机插件用法见 [omp-live-extension/README.md](../omp-live-extension/README.md)。

最后在自己的机上核对：电脑 TUI 留在原处，打开手机实时会话；先看两端是否有同一条旧文字。再从手机发送一条测试文字，看电脑原会话是否收到。离开手机，在电脑继续打字，再进入看新内容。若要验证另一个设备，先各自配对，两台都加入后只从其中一台离开。该手工步骤会使用你的真实 OMP；不想调用模型，只做浏览/离开或运行上面的隔离测试。

## 来源和协议

底本为 [Rinai-R/omp-mobile `375bd75`](https://github.com/Rinai-R/omp-mobile/tree/375bd754a577d02e0c2336f68e4edca4ca1f8f7a)，保留原 [Apache-2.0 License](../LICENSE)、[NOTICE](../NOTICE) 和 vendored 第三方许可。本分支为独立构建，不是上游代码发布或 npm 发布；未替你更改 VPS，原有自动发布工作流也已移除。见[变更与许可说明](FORK-NOTICE.md)。本分支添加的实时协议独立于 OMP 官方 Collab，依托原 OMP Mobile 已认证的设备通道，不宣称兼容官方的公开会话链接。在手机上只需选机器和会话。
