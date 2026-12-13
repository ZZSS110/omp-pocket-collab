// SPDX-License-Identifier: Apache-2.0
// Owner-local OMP commands. This module never reads/writes credentials, launches a
// process, admits a remote command, or implements an alternate relay protocol.
// getHost must pin a verified, owner-local daemon AND its exact HTTPS origin
// through dispatch. An authenticated account alone is NOT a native room grant.

const HELP = "首次连接可输入 /pocket setup；单独登录用 /pocket login https://你的中继地址 登录；用 /pocket status 查看状态，/pocket logout 退出本机。请勿把账号、密码或验证码写进命令。";
const TITLE = "OMP Pocket：";
const errors = Object.freeze({
  origin_required: "还没有配置中继地址。",
  origin_mismatch: "这台主机已有不同的中继配置。已保留原配置，没有切换或发送密码。",
  invalid_origin: "请输入完整的 HTTPS 中继地址，可含端口；不能有路径、账号、密码、查询或片段。",
  existing_daemon: "Pocket 私有状态与监听进程不匹配，未连接或终止任何服务。",
  legacy_pocket_running:"旧 Pocket 主机仍在使用共享目录。先用原安装的方式退出旧 Pocket（不要停独立 OMP Mobile），再运行 /pocket setup 重新登录并核对手机。",
  legacy_owner_unverified:"旧目录内有无法证实归属的进程记录，未启动第二个主机。请先在本地核对其归属；不要停止独立 OMP Mobile。",
  storage_unsafe:"Pocket 私有目录或归属标记无法安全验证，未接管或修改目录。",
  owner_lock:"Pocket 私有运行锁仍在，未重复启动。请先在本机核实先前 Pocket 进程是否已退出。",
  start_failed:"Pocket 私有主机未启动。请检查私有状态权限和原分配的本机端口是否被占用；不会连接、接管或关闭占用者。",
  not_running: "本机服务未运行。可以用 /pocket login 启动并连接。",
  invalid_status: "无法核实本机服务及其中继地址，未继续操作。",
  unauthorized: "中继拒绝了登录。请确认地址和账号。",
  authentication_rejected: "中继拒绝了登录。请确认地址和账号。",
  login_refused: "中继拒绝了登录。请确认地址和账号。",
  unsafe_state: "本机配置或文件权限无法安全验证，未继续操作。",
  no_runtime: "没有找到可用的 OMP 运行时。请确认本机 OMP 安装完整。",
});
const fail = (code) => Object.assign(new Error(code), {code});
const codeOf = (e) => typeof e?.code === "string" ? e.code : "";
const known = (code) => Object.hasOwn(errors, code) ? errors[code] : undefined;

export function normalizePocketOrigin(value) {
  if (typeof value !== "string" || value.length > 2048) throw fail("invalid_origin");
  const x = value.trim();
  // Reject even empty userinfo, query or fragment; WHATWG strips some of these.
  // Do not silently fix path traversal, escaped characters or embedded whitespace.
  const m = /^https:\/\/(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::([0-9]{1,5}))?\/?$/i.exec(x);
  if (!m || !m[1].startsWith("[") && (m[1].length > 253 || !m[1].split(".").every(
    (part) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(part)
  )) || (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535))) throw fail("invalid_origin");
  let uri;
  try { uri = new URL(x); } catch { throw fail("invalid_origin"); }
  // WHATWG accepts surprising numeric host shorthand (127.1, 0177.0.0.1).
  if (!m[1].startsWith("[") && uri.hostname !== m[1].toLowerCase()) throw fail("invalid_origin");
  return uri.origin;
}

function checkedStatus(state, expectedOrigin) {
  if (!state || state.running !== true || typeof state.paired !== "boolean" || typeof state.online !== "boolean") {
    throw fail(state?.running === false ? "not_running" : "invalid_status");
  }
  const origin = normalizePocketOrigin(state.server);
  if (expectedOrigin !== undefined && origin !== expectedOrigin) throw fail("origin_mismatch");
  return {origin, paired:state.paired, online:state.online, account:typeof state.account === "string",
    nativeReady:state.nativeReady === true, localSignout:state.localSignout};
}
function stateText(s) {
  if(s.localSignout==="pending") return s.origin+"：本机退出尚未清理完毕；请在本机重试 /pocket logout。";
  if(s.localSignout==="unavailable") return s.origin+"：无法安全核实本机登录状态，请检查主机配置。";
  const pairing = s.paired ? s.account ? "已登录" : "已配对（保留现有配对）" : "尚未登录或配对";
  const native = s.nativeReady ? "本机协作服务已就绪；仅已授权的会话可见。" : "原生协作尚未就绪；登录不会自动共享会话。";
  return s.origin + "：" + pairing + "，" + (s.online ? "主机在线。" : "主机尚未连上中继。") + native;
}
function bodySize(x, limit) {
  return typeof x === "string" && x.length > 0 && x.length <= limit && Buffer.byteLength(x,"utf8") <= limit;
}

/** No plaintext credential or registration code is accepted as an argument. */
export function createPocketSetupHandler({getHost}) {
  if (typeof getHost !== "function") throw new TypeError("getHost required");
  let busy = false;
  return async function pocketSetup(args, ctx, forWizard = false) {
    const ui = ctx?.ui;
    if (!ui || typeof ui.notify !== "function") return;
    const notify = (message, kind="info") => ui.notify(TITLE + message, kind);
    // ACP/RPC can forward input through a client that does not actually mask it.
    // The host TUI's plain input is local; its form/select dialogs can be mirrored.
    if (ctx.mode !== "tui" || ctx.hasUI === false) {
      notify("此命令只能在这台主机的本地交互式 OMP 终端使用。", "warning"); return;
    }
    const line = typeof args === "string" ? args.trim() : "";
    if (!line || line === "help") { notify(HELP); return; }
    const match = /^(login)(?:[ \t]+(\S+))?$|^(status)$/.exec(line);
    if (!match || line.length > 2100) { notify(HELP, "warning"); return; }
    const operation = match[1] ?? "status";
    if (busy) { notify("已有操作进行中；未发起第二次请求。", "warning"); return; }
    busy = true;
    let dispatched = false;
    try {
      let origin = match[2] === undefined ? undefined : normalizePocketOrigin(match[2]);
      const hostFor = () => getHost({origin, cwd:ctx.cwd, operation});
      let host;
      try { host = await hostFor(); }
      catch (e) {
        if (codeOf(e) !== "origin_required" || operation !== "login" || origin !== undefined) throw e;
        const value = await ui.input("OMP Pocket：中继地址", "https://你的中继地址");
        if (value === undefined || value === null || value === "") { notify("已取消，没有发送登录凭证。"); return; }
        origin = normalizePocketOrigin(value);
        host = await hostFor();
      }
      let raw = await host.status();
      let state = checkedStatus(raw, origin);
      const expected = state.origin;
      // This ticket stays in the local command closure; no identity, keys or status
      // payload are returned to OMP or the phone. Pin each later step to this same
      // supervisor (process+origin), and to the named login just displayed.
      const complete = () => {
        if (!forWizard) { notify(stateText(state)); return; }
        if (!state.paired || !state.account || state.localSignout) {
          notify(stateText(state)+" 引导只适用于同一中继的已登录账号；不会替换现有配对。","warning"); return;
        }
        const account = raw.account;
        return Object.freeze({origin:expected, ownedReady:async()=>{
          const row=await host.status(),s=checkedStatus(row,expected);
          return s.paired && s.online && s.nativeReady && !s.localSignout && row.account===account &&
            row.autoSessionSharingSupported===true && row.ownedWorkspaceSetup===true;
        }, mobileReady:async()=>{
          const row=await host.status(), s=checkedStatus(row,expected);
          return s.paired && s.online && s.nativeReady && !s.localSignout && row.account===account && row.mobileReadSupported===true;
        },check:async()=>{
          const row=await host.status(), s=checkedStatus(row,expected);
          if (!s.paired || !s.account || s.localSignout || row.account!==account) throw fail("invalid_status");
          if (!s.nativeReady || row.autoSessionSharingSupported!==true) return "not-capable";
          return s.online ? "ready" : "connecting";
        }});
      };
      if (operation === "status" || state.paired || (forWizard && state.localSignout)) return complete();
      if(host.legacyHint==="previous-pocket")notify("检测到旧 Pocket 的本地标记。新主机不会复制旧身份、凭据或授权。请在此重新登录，手机选择新的 OMP Pocket 主机并核对配对。");
      else if(host.legacyHint==="separate-or-unknown")notify("发现独立 Mobile 或未识别的旧目录，未读取登录凭据。Pocket 在私有目录单独登录、配对；原 Mobile 不变。");
      const accountText = await ui.input("OMP Pocket：登录 " + expected + " 的账号", "邮箱或账号");
      if (accountText === undefined || accountText === null || accountText === "") { notify("已取消，没有发送登录凭证。"); return; }
      const account = typeof accountText === "string" ? accountText.trim() : "";
      if (!bodySize(account, 320) || /[\u0000-\u0020\u007f-\u009f]/u.test(account)) {
        notify("账号格式不正确，没有发送登录凭证。", "warning"); return;
      }
      const password = await ui.input("OMP Pocket：" + expected + " 的密码（隐藏输入）", undefined, {secret:true});
      if (password === undefined || password === null || password === "") { notify("已取消，没有发送登录凭证。"); return; }
      if (!bodySize(password, 8192)) { notify("密码长度不受支持，没有发送。", "warning"); return; }
      // Recheck what was displayed before invoking the owned local endpoint.
      // The supervisor must additionally verify its pin in login() itself.
      raw = await host.status(); state = checkedStatus(raw, expected);
      if (state.paired || (forWizard && state.localSignout)) return complete();
      dispatched = true;
      raw = await host.login({account,password}); state = checkedStatus(raw, expected);
      if (!state.paired || !state.account) {
        notify("没有收到账号已登录的凭据确认。先用 /pocket status 检查；不会自动重试。", "warning"); return;
      }
      return complete();
    } catch(e) {
      const code = codeOf(e);
      const msg = dispatched ?
        (["unauthorized","authentication_rejected","login_refused"].includes(code)
          ? known(code) : "登录结果未确认。先用 /pocket status 检查；不会自动重试。")
        : (known(code) || "未能核实本机服务或连接指定中继，没有发送登录凭证。可用 /pocket status 检查。");
      notify(msg,"warning"); // Never render server-supplied messages, account strings, tokens or untrusted URLs.
    } finally { busy = false; }
  };
}
