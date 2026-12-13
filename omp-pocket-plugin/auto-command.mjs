// SPDX-License-Identifier: Apache-2.0
const usage = "用法：/pocket auto on | status | off | launch | shortcut。launch 显示完整启动命令；shortcut 创建可选快捷方式。";
const errors = Object.freeze({
  native_consent_account: "自动协作需要主机用账号密码登录，并由同一中继验证手机属于该账号。匿名或无法验证的配对不启用。",
  native_consent_unpaired: "手机尚未完成可信配对。先让手机连接此主机一次。",
  native_consent_changed: "确认时主机或配对设备变了，未更新权限。请重试。",
  native_consent_busy: "有另一项本机授权在进行，请重试。",
  native_consent_invalid: "选项无效，权限未变。",
});
export const safeDevice = value =>
  value && typeof value.deviceId === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value.deviceId) &&
  typeof value.name === "string" &&
  /^[\p{L}\p{N} ._-]{1,48}$/u.test(value.name) &&
  typeof value.fingerprint === "string" &&
  /^[0-9A-F]{4} [0-9A-F]{4} [0-9A-F]{4}$/u.test(value.fingerprint);
export const label = d => d.name + " · " + d.fingerprint + " · " + d.deviceId;

export const pocketGrantDescription = phone => label(phone)+"\n这台手机能读取自动共享会话当前分支从最近一次 /clear 之后的用户和助手正文，包括加入前的消息，并发送普通消息。不开放其他分支或归档，不是同账号的所有手机。可用 /pocket auto off 撤销。";

export function createPocketAutoCommand({readConsent,enableAuto,disableAuto,afterEnable=async()=>{},launchHint=()=>null,readyHost=async()=>true,hostStatus=async()=>null}) {
  let running = false;
  return async (input, ctx) => {
    if (ctx?.mode !== "tui" || ctx.hasUI === false || !ctx.ui) return;
    const ui = ctx.ui;
    const notify = (text, kind="info") => ui.notify("OMP Pocket: "+text,kind);
    if (!/^auto(?: (?:on|off|status|launch))?$/u.test(input)) { notify(usage,"warning"); return; }
    if (running) { notify("自动协作设置正在处理，请稍后再试。","warning"); return; }
    running = true;
    try {
      const state = readConsent();
      if (!state.enabled) { notify("先运行 /pocket login 连接主机。","warning"); return; }
      const devices = Array.from(state.devices ?? []).filter(safeDevice);
      const current = state.trustedPhone;
      const currentDevice = current ? devices.find(d => d.deviceId === current.deviceId) : null;
      const describe = currentDevice && current?.paired === true ? label(currentDevice) : "原配对已变化或已失效";
      if (input === "auto launch") {
        const hint = currentDevice && current?.paired === true ? launchHint() : null;
        notify(hint ? "在普通终端运行以下命令开启自动协作会话：\n" + hint
                    : "先用 /pocket auto on 为这台主机选定一台已配对手机。");
        return;
      }
      if (input === "auto" || input === "auto status") {
        const result = current ? await hostStatus(ctx) : null;
        const state = result?.standingDiagnostics?.state ?? result?.standingStatus;
        const verdict = ({
          awaiting_phone: "等待所选手机连上这台主机",
          other_phone_connected: "连上的是另一条手机身份；请在手机设置核对设备 ID 和指纹",
          pin_missing: "所选手机的配对记录不存在",
          pin_changed: "手机的配对身份已变；请核对本机指纹后再重新选择",
          native_channel_unavailable: "所选手机已连接中继，但没有建立原生协作通道；请在手机打开原生协作并刷新。",
          channel_mismatch: "已连接，但加密连接的设备身份没有匹配",
          host_login_required: "主机需要用中继账号密码登录",
          account_changed: "授权时的中继账号已变或不匹配",
          unsupported_relay: "当前中继不能证明两端同账号，自动协作保持关闭",
          awaiting_verification: "请从手机打开原生协作列表，触发同账号验证",
          verifying: "正在验证两端中继账号",
          verified: "同账号与手机身份已验证",
          relay_unavailable: "无法向中继验证账号，请稍后刷新原生协作",
          account_rejected: "中继没有通过两端身份验证",
          unverified: "中继没有通过同账号验证；自动协作不会开放",
          unavailable: "后台未就绪",
        })[state];
        const directory = state === "verified" ? ({
          not_requested:"尚未请求会话列表",
          empty:"当前没有符合条件的协作会话",
          rooms:"已发现可加入的会话",
          query_failed:"主机读取协作会话目录失败",
          stale:"上一次列表已过期，请在手机刷新",
        })[result?.standingDiagnostics?.directory] : null;
        notify(current ? "自动协作手机："+[describe,verdict,directory].filter(Boolean).join(" · ") : "自动协作未开启。使用 /pocket auto on。");
        return;
      }
      if (input === "auto off") {
        if (!current) { notify("自动协作未开启。"); return; }
        if (await ui.confirm("停止自动协作？","这会撤销该手机的自动加入和发言权限，不会关掉 OMP。逐个共享的会话不受影响。") !== true) return;
        const disabled = await disableAuto({}, state);
        notify(disabled ? "自动协作已关闭。已手动共享的会话不变。" : "没有自动协作权限需要撤销。");
        return;
      }
      if (!(await readyHost(ctx))) {
        notify("当前后台服务还未运行支持自动协作的版本。现有会话不用停；等主机维护后重新进入 OMP 执行 /pocket login。","warning");
        return;
      }
      if (!devices.length) { notify(errors.native_consent_unpaired,"warning"); return; }
      const options = devices.map(label);
      const selected = await ui.select("选择可直接加入并发言的手机", options);
      const phone = devices[options.indexOf(selected)];
      if (!phone) return;
      if(current?.paired===true && current.access==="control" &&
          current.deviceId===phone.deviceId && state.activeContextEnabled===true){
        notify("这部手机已获协作发言权，原有权限保持不变。"+(state.historyEnabled===true
          ?"手机刷新即可查看普通历史。":"需要普通历史时，请在本机运行 /pocket setup。"));
        return;
      }
      if (await ui.confirm("给这台手机持续访问权？",pocketGrantDescription(phone)) !== true) return;
      await enableAuto({deviceId:phone.deviceId,access:"control",activeContext:true}, state);
      try {
        await afterEnable(state, ctx);
        const hint = launchHint();
        notify("已允许这台手机直接加入并发言。" +
          (hint ? " 在普通终端直接复制以下命令启动新的协作会话：\n" + hint +
            "\n也可以先在 OMP 中运行 /pocket auto shortcut；提示准备好后，再在普通终端运行 ~/.local/bin/omp-pocket。\n已经打开而没共享的会话不会被自动接管。用 /pocket auto launch 可再查看完整命令。" : ""));
      } catch {
        notify("已允许这台手机加入当前共享的会话，但自动启动配置未就绪。","warning");
      }
    } catch (err) {
      notify(Object.hasOwn(errors,err?.code)?errors[err.code]:"未能完成自动协作设置；可用 /pocket auto status 查看。","warning");
    } finally {
      running = false;
    }
  };
}
