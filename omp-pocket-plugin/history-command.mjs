// SPDX-License-Identifier: Apache-2.0
// Local owner consent. No call from handset RPC and no archive read on this path.
const messages = Object.freeze({
  native_consent_unpaired: "还没有设置可直接协作的手机。请先在这台主机用 /pocket auto on。",
  native_consent_changed: "确认时主机或手机身份已变化，这次未更改权限。",
  native_consent_account: "主机或手机的中继账号未验证，不能开启历史会话。",
  native_consent_busy: "另一个授权操作正在进行，请稍后重试。",
  native_consent_storage: "本机授权存储不安全或不可用，未更改权限。",
});

export function createHistoryCommand({readConsent,setHistory,hostReady=async()=>true}={}) {
  let busy = false;
  return async (input,ctx) => {
    if (ctx?.mode !== "tui" || ctx.hasUI === false || !ctx.ui) return;
    const ui = ctx.ui;
    const say = (s,k="info") => ui.notify("OMP Pocket: "+s,k);
    if (!/^history(?: (?:on|off|status))?$/u.test(input)) {
      say("用法：/pocket history on | off | status","warning");
      return;
    }
    if (busy) { say("正在处理历史会话设置，请稍后重试。","warning"); return; }
    busy = true;
    try {
      const status = readConsent();
      if (input === "history" || input === "history status") {
        say(status.historyEnabled === true
          ? "这台主机允许指定手机查看保存的会话。用 /pocket history off 关闭。"
          : "未向手机开放保存的会话。");
        return;
      }
      const enable = input === "history on";
      const ready = async () => {
        const state = await hostReady(ctx);
        if (state === true) return true;
        say(state === "layout"
          ? "无法验证默认历史库或会话占用锁目录。未开启历史，也未修改文件。此版本不读取其他存储布局。"
          : "默认历史库检查通过，但当前主机后台未就绪或没有启用历史支持。等后台正常退出后，用 /pocket login 启动；不用关闭正在运行的 OMP 会话。", "warning");
        return false;
      };
      if (enable && !await ready()) return;
      if (!enable && status.historyEnabled !== true) {
        say("历史会话已经关闭。");
        return;
      }
      const phone = status.trustedPhone;
      if (!phone?.deviceId || (enable && phone.paired !== true)) {
        say(messages.native_consent_unpaired,"warning");
        return;
      }
      if (enable && status.historyEnabled === true) {
        say("指定手机已经可以查看本机保存的会话。");
        return;
      }
      if (enable) {
        const current = Array.isArray(status.devices) && status.devices.find(d => d.deviceId === phone.deviceId);
        if (!current || typeof current.fingerprint !== "string" ||
            !/^[0-9A-F]{4}(?: [0-9A-F]{4}){2}$/u.test(current.fingerprint)) {
          say(messages.native_consent_unpaired,"warning");
          return;
        }
        if (await ui.confirm("允许这台手机读取历史会话？",
          "手机指纹："+current.fingerprint+"。它将能浏览此 Linux 用户以前保存的会话和历史文本；只读，不会开启或接管 OMP。可以随时关闭。") !== true) return;
      } else if (await ui.confirm("停止在手机查看历史？",
          "撤销历史会话访问，不关闭任何进程，也不改变当前实时协作。") !== true) return;
      if (enable && !await ready()) return;
      const saved = await setHistory({deviceId:phone.deviceId,enabled:enable},status);
      if (saved?.enabled !== enable) { say("无法确认权限变化，请运行 /pocket history status。","warning"); return; }
      say(enable ? "已向指定手机开放保存的会话。请在手机打开「历史会话」。" : "手机的历史会话访问已关闭。");
    } catch (e) {
      say(Object.hasOwn(messages,e?.code)?messages[e.code]:"无法完成历史会话设置。","warning");
    } finally { busy = false; }
  };
}
