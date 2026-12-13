// SPDX-License-Identifier: Apache-2.0
import {createDesktopCommand} from "./desktop-command.mjs";
import {handleOwnedWorkspaceCommand} from "./owned-command.mjs";
import { installContextSource } from "../daemon/src/active-context.mjs";
import { createPocketLogoutCommand } from "./logout-command.mjs";
import { createPocketSetupHandler } from "./setup-command.mjs";
import { getHost } from "./host-supervisor.mjs";
import { createPocketAutoCommand } from "./auto-command.mjs";
import { pocketRuntimeIdentityError } from "./runtime-policy.mjs";
import {savePocketMobileFromTui} from "./mobile-owner-save.mjs";
import { createPocketSetupWizard } from "./setup-wizard.mjs";
import { installPocketShortcut, inspectPocketShortcut } from "./auto-shortcut.mjs";
import { createHistoryCommand } from "./history-command.mjs";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { checkDefaultHistoryLayout } from "../daemon/src/history-layout.mjs";

const shQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
const autoLaunchPath = fileURLToPath(new URL("./auto-launch.mjs", import.meta.url));
const launchHint = () => "BUN_BE_BUN=1 " + shQuote(process.execPath) + " --no-install " + shQuote(autoLaunchPath);
import {
  getNativeConsentStatus,
  getWorkspaceOwnerWitness,
  grantNativeCollab,
  setNativeHistoryAccess, setNativeCommandAccess,
  setNativeMobileReadAccess,
  getMobileOwnerWitness,
  enableNativeTrustedPhone,
  disableNativeTrustedPhone,
  listNativeCollabLocalRooms,
  pickNativeOwnerGrant,
} from "../daemon/src/native-collab-consent.mjs";

const suggestions = [
  {value:"desktop",label:"desktop",description:"在本机使用 Pocket 专用会话，或把本机写席明确交给手机"},
  { value:"setup",label:"setup",description:"首次连接：登录中继，核对手机，可选开放手机专用工作区" },
  { value: "login", label: "login", description: "Connect OMP Pocket to your HTTPS relay" },
  {value:"workspace mobile",label:"workspace mobile",description:"在本机授权当前目录成为手机专用工作区"},
  {value:"workspace mobile status",label:"workspace mobile status",description:"查看专用工作区授权"},
  {value:"workspace mobile resume",label:"workspace mobile resume",description:"查看或显式授权手机在普通 OMP 已释放的原历史文件上继续会话"},
  {value:"workspace mobile resume on",label:"workspace mobile resume on",description:"用本机逐键确认授权继续已释放的普通 OMP 原会话"},
  {value:"workspace mobile resume all",label:"workspace mobile resume all",description:"用本机逐键确认允许从所有普通历史原始项目目录继续；新建会话仍限指定工作区"},
  {value:"workspace mobile resume status",label:"workspace mobile resume status",description:"查看普通历史续接是否已授权"},
  {value:"workspace mobile off",label:"workspace mobile off",description:"撤销专用工作区授权"},
  { value:"logout",label:"logout",description:"Sign out this host locally; keep running OMP sessions" },
  { value: "status", label: "status", description: "Inspect the local host without starting it" },
  { value: "history", label: "history", description: "Manage read-only access to saved sessions for the selected phone" },
  { value: "auto", label: "auto", description: "Manage the trusted phone for direct session access" },
  { value: "auto launch", label: "auto launch", description: "显示可直接复制到终端的完整启动命令" },
  { value: "auto shortcut", label: "auto shortcut", description: "在本机创建可选快捷命令，不修改 PATH" },
  { value: "share", label: "share", description: "Share one existing native room with one paired phone" },
];
const safeErrors = Object.freeze({
  native_consent_unpaired: "请先在手机选择并连接这台主机，再回来选设备。",
  native_consent_room: "未找到符合权限的共享会话。请先在目标 OMP 会话用 /collab 开启本机共享。",
  native_consent_changed: "确认时设备或会话已变化，请重新选择。未授权。",
  native_consent_busy: "另一个授权操作正在进行，请稍后重试。",
  native_consent_invalid: "选项无效，未授权。",
});

export function createPocketExtension({
  desktopDependencies={},host = getHost,ownedWorkspaceCommand=handleOwnedWorkspaceCommand,
  setupHistoryCommand,
  readConsent = getNativeConsentStatus, readOwnedWitness = getWorkspaceOwnerWitness,
  listRooms = listNativeCollabLocalRooms,
  pick = pickNativeOwnerGrant,
  grant = grantNativeCollab,
  enableAuto = enableNativeTrustedPhone,
  disableAuto = disableNativeTrustedPhone,
  setHistory = setNativeHistoryAccess,
  setMobile = setNativeMobileReadAccess,
  saveMobile = async ctx=>{
    const {verifyPocketRuntimeRoot,readPocketOwnerId}=await import("../daemon/src/pocket-layout.mjs");
    return savePocketMobileFromTui(ctx,{root:verifyPocketRuntimeRoot,owner:readPocketOwnerId,read:getMobileOwnerWitness});
  },
  inspectShortcut = inspectPocketShortcut,
  installShortcut = installPocketShortcut,
} = {}) {
  return function pocketExtension(omp) {
    installContextSource(omp);
    const desktop=createDesktopCommand({host,...desktopDependencies});
    const setup = createPocketSetupHandler({ getHost: host });
    const logout = createPocketLogoutCommand({getHost:host});
    const hostStatus = async (ctx) => {
      try {
        const bound = await host({ cwd: ctx.cwd, operation: "status" });
        return await bound.status();
      } catch { return null; }
    };
    const readyHost = async (ctx) => {
      const state = await hostStatus(ctx);
      return state?.running === true && state.nativeReady === true && state.autoSessionSharingSupported === true;
    };
    const archiveReady = async (ctx) => {
      if(!checkDefaultHistoryLayout({home:homedir(),env:process.env}))return "layout";
      const state=await hostStatus(ctx);
      return state?.running===true&&state.nativeReady===true&&state.autoSessionSharingSupported===true&&state.ownedWorkspaceSetup===true&&state.historySupported===true;
    };
    const automatic = createPocketAutoCommand({ readConsent, enableAuto, disableAuto, launchHint, readyHost, hostStatus });
    const history = createHistoryCommand({
      readConsent, setHistory,
      hostReady: async (ctx) => {
        // This authorizes the independently verified default archive. The
        // open TUI may use --session-dir or a bucket that does not exist yet.
        // Never infer or widen the archive scope from that active session.
        if(!checkDefaultHistoryLayout({home:homedir(),env:process.env}))return "layout";
        const state = await hostStatus(ctx);
        return state?.running === true && state.historySupported === true;
      },
    });
    const wizard = createPocketSetupWizard({login:setup,readConsent,readOwnedWitness,ownedWorkspaceCommand,
      setCommands:setNativeCommandAccess,enableHistory:setupHistoryCommand??(ctx=>history("history on",ctx)),archiveReady,enableAuto,setMobile,saveMobile,inspectShortcut,installShortcut,launchHint});
    let sharing = false;
    omp.registerCommand("pocket", {
      description: "OMP Pocket: connect this host or share one native session with a paired phone",
      getArgumentCompletions: (prefix) =>
        suggestions.filter(({ value }) => value.startsWith(prefix.trim())),
      async handler(args, ctx) {
        const input = typeof args === "string" ? args.trim() : "";
        if (/^desktop(?:\s|$)/u.test(input))return desktop(input,ctx);
        if (/^workspace mobile(?:\s|$)/u.test(input))return ownedWorkspaceCommand(input,ctx,{ready:readyHost,archiveReady});
        if (/^setup(?:\s|$)/u.test(input)) return wizard(input,ctx);
        if (/^mobile(?:\s|$)/u.test(input)) {
          if(ctx.mode!=="tui"||ctx.hasUI!==true||ctx.agent?.kind!=="main"||typeof ctx.ui?.input!=="function")return;
          if(input==="mobile save")return saveMobile(ctx);
          const s=readConsent();
          if(input==="mobile off" && s.trustedPhone?.deviceId) {
            setMobile({deviceId:s.trustedPhone.deviceId,enabled:false},s);
            ctx.ui.notify("OMP Pocket：已关闭内置 Mobile 读取；不会关闭或打断桌面会话。","info");
          }else ctx.ui.notify("OMP Pocket：内置 Mobile 只读"+(s.mobileEnabled?"已开启":"未开启")+"。用 /pocket setup 核对手机并选择开启；用 /pocket mobile off 关闭。","info");
          return;
        }
        if (/^logout(?:\s|$)/u.test(input)) return logout(input,ctx);
        if (/^history(?:\s|$)/u.test(input)) return history(input, ctx);
        if (input === "auto shortcut") {
          if (ctx.mode !== "tui" || ctx.hasUI === false || !ctx.ui) return;
          try {
            const { status } = await installPocketShortcut();
            if (status === "occupied") {
              ctx.ui.notify("OMP Pocket：~/.local/bin/omp-pocket 已被占用，原文件未改动。请改用 /pocket auto launch 显示的完整命令。", "warning");
            } else {
              ctx.ui.notify("OMP Pocket：已准备好 ~/.local/bin/omp-pocket。请在普通终端运行这个完整路径，不需要修改 PATH。");
            }
          } catch (err) {
            ctx.ui.notify("OMP Pocket："+(err?.code==="shortcut_unsupported"?pocketRuntimeIdentityError:"无法安全创建快捷命令。用 /pocket auto launch 查看完整命令。"), "warning");
          }
          return;
        }
        if (/^auto(?:\s|$)/u.test(input)) return automatic(input, ctx);
        if (!/^share(?:\s|$)/u.test(input)) return setup(input, ctx);
        if (ctx.mode !== "tui" || ctx.hasUI === false || !ctx.ui) return;
        const notify = (message, kind = "info") => ctx.ui.notify("OMP Pocket: " + message, kind);
        if (!/^share(?: (?:view|control))?$/u.test(input)) {
          notify("用法：/pocket share [view|control]，默认只读。", "warning");
          return;
        }
        if (sharing) {
          notify("另一个共享授权正在进行。", "warning");
          return;
        }
        sharing = true;
        try {
          const access = input.endsWith(" control") ? "control" : "view";
          const consent = readConsent();
          if (!consent.enabled) {
            notify("主机尚未开启原生协作。先运行 /pocket login。", "warning");
            return;
          }
          const rooms = await listRooms();
          if (!rooms.some(r => r.relayConnected && (access === "view" || r.access === "control"))) {
            const mode = access === "control" ? "start" : "view";
            notify("在要共享的会话运行 /collab " + mode + " " + consent.relayOrigin + "，再重试。", "warning");
            return;
          }
          // Each prompt includes only the current choice list; credentials
          // and native share links never enter this console interaction.
          const lines = [];
          const choice = await pick({
            devices: consent.devices, rooms, access,
            write: line => lines.push(line),
            ask: question => {
              const list = lines.splice(0).join("\n");
              return ctx.ui.input(list ? list + "\n" + question : question);
            },
          });
          if (!choice) { notify("已取消，未改权限。"); return; }
          const result = await grant(choice, consent);
          notify(result.access === "control"
            ? "该手机已获当前会话的发言权限，有效期 8 小时。"
            : "该手机已获当前会话的只读权限，有效期 8 小时。");
        } catch (err) {
          notify(Object.hasOwn(safeErrors, err?.code)
            ? safeErrors[err.code] : "未能确认授权。请检查本机中继和会话状态。", "warning");
        } finally {
          sharing = false;
        }
      },
    });
  };
}

export default createPocketExtension();
