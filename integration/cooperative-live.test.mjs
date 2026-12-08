// SPDX-License-Identifier: Apache-2.0
// Cross-component contract: real app transport API -> real daemon tunnel router -> owner-only
// Unix IPC -> actual OMP extension; the TUI runtime and already-paired Noise peer contexts
// are synthetic. No actual OMP/LLM, DSH account, public network or existing user state.
import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const BASE = "/collab/live";
const jsonHeaders = { "content-type": "application/json" };
const ordinaryText = "从手机继续当前对话";
const desktopText = "电脑原来的普通消息";
const responseText = "同一个本地 OMP 回复";

async function waitFor(label, fn, timeout = 7000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await sleep(50);
  } while (Date.now() < deadline);
  throw new Error("timed out waiting for " + label);
}

// Only the underlying Noise transport is replaced. Device identity is provided to createTunnelRouter
// by the authenticated host controller, never in this fake phone's headers/body/query.
function pairedTransport(createTunnelRouter, daemonTarget, cooperative, peer) {
  const mail = new Map(), paths = [];
  const router = createTunnelRouter(daemonTarget, async (frame) => {
    const event = frame.payload?.data, handle = mail.get(event?.id);
    if (!handle) return;
    if (typeof event.text === "string") handle.parts.push(event.text);
    if (event.error) handle.error = true;
    if (event.done || event.error) handle.done = true;
  }, peer ? { cooperative, peer } : undefined);
  async function fetcher(_machine, path, init = {}) {
    assert.ok(path === "/hello" || path === BASE || path.startsWith(BASE + "/"), "the phone app requested a legacy route");
    paths.push(path.split("?")[0]);
    const id = randomUUID(), state = { parts: [], done: false, error: false }; mail.set(id, state);
    try {
      const r = await router.handle({ type: "rpc.request", id: randomUUID(), payload: {
        method: "omp.http.open", params: { id, path, method: init.method || "GET", headers: init.headers || {}, body: init.body },
      } });
      assert.equal(r.type, "rpc.response", "expected a finite HTTP-like result through the authenticated tunnel");
      const status = r.payload.result.status;
      await waitFor("single JSON response frame", () => state.done);
      assert.equal(state.error, false);
      return new Response(state.parts.join(""), { status, headers: { "content-type": "application/json" } });
    } finally { mail.delete(id); }
  }
  return { fetcher, paths, close: () => router.closePeerStreams() };
}

// A fresh object supplies only the extension contract; no terminal, child-process or tool-approval
// API is provided. Desktop and phone messages share exactly this in-memory running session.
function sampleOMP() {
  const id = randomUUID();
  const branch = [{ type:"message", message:{ role:"user", content:desktopText } },
    { type:"message", message:{ role:"toolResult", content:"private tool fixture" } },
    { type:"message", message:{ role:"assistant", content:[{ type:"thinking", thinking:"ignored reasoning" }] } }];
  const received = [], hooks = new Map(), commands = new Map(), notices = [];
  let currentId=id, yes=true;
  const ctx = { mode:"tui", hasUI:true, agent:{kind:"main"}, cwd:"/synthetic",
    sessionManager:{ getSessionId:()=>currentId, getHeader:()=>({id:currentId}), getBranch:()=>branch, getSessionName:()=>"Fixture desktop" },
    isIdle:()=>true, hasPendingMessages:()=>false, getPendingToolApprovals:()=>[], getPendingPlanReview:()=>undefined,
    ui:{ confirm:async()=>yes, notify:(s)=>notices.push(String(s)), setStatus:()=>{} } };
  const pi = {
    on:(e,fn)=>hooks.set(e,[...(hooks.get(e)||[]),fn]),
    registerCommand:(name,opts)=>commands.set(name,opts.handler),
    sendUserMessage(text, options) {
      assert.equal(options?.deliverAs, "followUp");
      received.push({ session:currentId,text });
      branch.push({type:"message",message:{role:"user",content:text}},
        {type:"message",message:{role:"assistant",content:[{type:"text",text:responseText}]}});
      return Promise.resolve();
    },
  };
  return { id, ctx, pi, branch, received, notices,
    command:async(args)=>{assert.ok(commands.has("mobile-live"));await commands.get("mobile-live")(args,ctx);},
    event:async(name,data={type:name})=>{for(const fn of hooks.get(name)??[])await fn(data,ctx);},
    newId:()=>{currentId=randomUUID();}, consent:b=>{yes=b;},
  };
}

// This substitute is not a network listener: both ends share only an expiring in-memory
// reference inside this test process. No bypass flag is exposed in the daemon or TUI.
// Actual peer/grant/scope/generation validation and ALL application code run unchanged.
function memoryBoundary(ErrorType,acceptSocket) {
  const endpoints=new Map(), fail=code=>{throw new ErrorType(code);};
  return {
    async publishEndpoint(id,dispatch) {
      const d={id,token:randomBytes(32).toString("hex"),dispatch};endpoints.set(id,d);
      return {close:()=>endpoints.delete(id)};
    },
    registry:{
      ids:async()=>[...endpoints.keys()],
      descriptor:async(_dir,id)=>endpoints.get(id)||fail("gone"),
      query:async(d,op,args={},current=()=>true)=>{
        if(!d || !current() || endpoints.get(d.id)!==d)fail("gone");
        // Use the PRODUCTION NDJSON size/auth/version/parser/reply logic. Only socket
        // allocation and on-disk owner/permission checks are modelled in this mode.
        const wire=await new Promise((resolve,reject)=>{
          const socket=Object.assign(new EventEmitter(),{unref(){},setTimeout(){},end:resolve,destroy:()=>reject(new ErrorType("gone"))});
          acceptSocket(socket,d.id,d.token,()=>{if(!current()||endpoints.get(d.id)!==d)fail("gone");},d.dispatch);
          socket.emit("data",Buffer.from(JSON.stringify({v:1,instanceId:d.id,token:d.token,op,...args})+"\n","utf8"));
        });
        const reply=JSON.parse(wire);
        return reply.ok===true?reply.data:fail(reply.error||"denied");
      },
    },
  };
}

async function unixAvailable(path) {
  return new Promise((resolve,reject)=>{
    const s=createServer();
    s.once("error",e=>{
      if(["EPERM","EACCES","EAFNOSUPPORT","ENOSYS","EOPNOTSUPP"].includes(e.code))resolve(false);else reject(e);
    });
    s.listen(path,()=>s.close(()=>resolve(true)));
  });
}

for(const transport of ["modelled-IPC","real-Unix-IPC"]) test(
  `paired phones cooperate with one live TUI, never take it over (${transport})`,
  {skip:process.platform==="win32",timeout:45_000}, async(t)=>{
  const dir = await mkdtemp(join(tmpdir(),"olive-")), live = join(dir,"live"), config = join(dir,"cfg");
  await Promise.all([mkdir(live,{mode:0o700}),mkdir(config,{mode:0o700})]);
  const env = {HOME:dir,XDG_CONFIG_HOME:config,OMP_MOBILE_LIVE_DIR:live};
  const old = Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]])); Object.assign(process.env,env);
  let host, secondHost, daemon, cooperative; const phones=[];
  t.after(async()=>{
    try {
      for(const phone of phones) await phone.close();
      await secondHost?.event("session_shutdown");await host?.event("session_shutdown");
      await cooperative?.close?.(); await daemon?.close();
    } finally {
      for(const [k,v] of Object.entries(old)) if(v===undefined)delete process.env[k]; else process.env[k]=v;
      await rm(dir,{recursive:true,force:true});
    }
  });
  if(transport==="real-Unix-IPC" && !await unixAvailable(join(dir,"probe.sock"))) {
    if(process.env.OMP_LIVE_REQUIRE_UNIX==="1")throw Error("This OS/sandbox denies Unix-domain sockets; run on the intended OMP host.");
    t.skip("OS/sandbox denies Unix-domain sockets; not evidence of production IPC availability.");return;
  }
  const [{Daemon},{createTunnelRouter},{CooperativeLive,CooperativeError},{default:register,registerMobileLive},{createCooperativeClient},{acceptSocket}]
    = await Promise.all([import("../daemon/src/server.mjs"),import("../daemon/src/relay.mjs"),
      import("../daemon/src/cooperative-live.mjs"),import("../omp-live-extension/index.mjs"),import("../app/src/cooperative.ts"),import("../omp-live-extension/ipc.mjs")]);
  const token=randomBytes(32).toString("hex");
  daemon=new Daemon({host:"127.0.0.1",port:0,cwd:dir,ompHome:dir,herdr:"off",omp:join(dir,"NO_REAL_OMP"),
    registryFile:join(dir,"registry.json"),stateFile:join(dir,"state.json")},token);
  await daemon.listen(); const target={port:daemon.server.address().port,token};
  const local="http://127.0.0.1:"+target.port;
  const belowTunnel=[];
  daemon.server.on("request",req=>belowTunnel.push((req.url??"").split("?")[0]));
  // The base daemon route is inaccessible, even for a bearer-authenticated direct connection.
  const raw=async(headers={})=>fetch(local+BASE,{headers,redirect:"error",signal:AbortSignal.timeout(2000)});
  assert.ok([401,403,404].includes((await raw()).status));
  assert.ok([403,404].includes((await raw({authorization:"Bearer "+token})).status));
  const hello=await fetch(local+"/hello").then(r=>r.json());
  // Capability advertising for direct endpoints may be intentionally hidden. The live route itself is never served raw.
  assert.ok(Array.isArray(hello.features));
  assert.equal(hello.features.includes("cooperative-live-v1"),false);
  const memory=transport==="modelled-IPC"?memoryBoundary(CooperativeError,acceptSocket):undefined;
  cooperative=new CooperativeLive({directory:live,...(memory?{registry:memory.registry}:{})});
  host=sampleOMP();
  const enroll=h=>memory?registerMobileLive(h.pi,{publishEndpoint:memory.publishEndpoint}):register(h.pi);
  enroll(host);
  await host.event("session_start");
  const mk=(peer,connection) => {
    const p=pairedTransport(createTunnelRouter,target,cooperative,peer?{peerDeviceId:peer,connectionId:connection}:null);
    const machine={id:"fixture-machine",url:"https://relay.example.invalid#fixture-host",token:"",
      name:"Fixture host",relay:{serverUrl:"https://relay.example.invalid",hostDeviceId:"fixture-host"}};
    p.machine=machine; p.client=createCooperativeClient(machine,p.fetcher); phones.push(p); return p;
  };
  const a=mk("phone-a","conn-a"), b=mk("phone-b","conn-b"), reconnected=mk("phone-a","other-connection"), noPeer=mk();
  assert.equal(await a.client.supported(),true,"the real relayed /hello advertises cooperative service");
  let directFetches=0;
  const directClient=createCooperativeClient({url:local,token},async()=>{directFetches++;throw Error("must not use raw HTTP");});
  assert.equal(await directClient.supported(),false);await assert.rejects(directClient.list());assert.equal(directFetches,0);
  const wrong=await noPeer.fetcher(noPeer.machine,BASE); assert.ok([401,403,404].includes(wrong.status));
  const before=belowTunnel.length;
  const rows=async(client)=>{const r=await client.list();return Array.isArray(r)?r:r.sessions;};
  assert.deepEqual(await rows(a.client),[]);
  host.consent(false); await host.command("on"); assert.deepEqual(await rows(a.client),[]);
  host.consent(true); await host.command("on");
  const advertised=await waitFor("owner-consented local session discovery",async()=> (await rows(a.client)).find(r=>r.sessionId===host.id));
  assert.match(advertised.instanceId,/^[a-f0-9]{32}$/);
  assert.equal((await rows(b.client))[0].instanceId,advertised.instanceId);
  const lease=await a.client.attach(advertised);
  const endpoint=BASE+"/"+advertised.instanceId;
  const gen=advertised.generation, snapPath=endpoint+"/snapshot?generation="+encodeURIComponent(String(gen));
  const view=await b.client.attach(advertised,"view"), grantHeaders=g=>({"X-OMP-Collab-Grant":g});
  const state=async(p,g)=>p.fetcher(p.machine,snapPath,{headers:grantHeaders(g)});
  assert.match(view.grant,/^[a-f0-9]{64}$/);
  const av=await a.client.snapshot(lease), bv=await b.client.snapshot(view);
  const texts=x=>x.messages.map(m=>m.text);
  assert.deepEqual(texts(av),[desktopText]); assert.deepEqual(texts(bv),[desktopText]);
  assert.ok([401,403,404,409,410].includes((await state(a,view.grant)).status),"a view grant cannot change peer");
  assert.ok([401,403,404,409,410].includes((await state(reconnected,lease.grant)).status),"a grant cannot change connection");
  assert.ok([401,403,404,409,410].includes((await state(a,"0".repeat(64))).status),"the wrong grant cannot read");
  const messageId=randomUUID();
  const nope=await b.fetcher(b.machine,endpoint+"/prompt",{method:"POST",headers:{...jsonHeaders,...grantHeaders(view.grant)},
    body:JSON.stringify({generation:gen,id:randomUUID(),text:"view only"})});
  assert.ok(!nope.ok,"a view-only attachment cannot write");
  await a.client.prompt(lease,messageId,ordinaryText);
  await a.client.prompt(lease,messageId,ordinaryText); // same admission receipt, no duplicate OMP input
  assert.deepEqual(host.received,[{session:host.id,text:ordinaryText}]);
  assert.ok(texts(await (await state(b,view.grant)).json()).includes(responseText));
  await a.client.detach(lease);
  assert.ok(!(await state(a,lease.grant)).ok);
  host.branch.push({type:"message",message:{role:"user",content:"电脑还在，同伴仍可观察"}});
  await host.event("message_end",{type:"message_end",message:host.branch.at(-1).message});
  assert.ok(texts(await (await state(b,view.grant)).json()).includes("电脑还在，同伴仍可观察"));
  assert.equal(daemon.sessions.size,0,"daemon must not spawn or resume an OMP process for a live row");
  await host.event("session_before_switch");host.newId();await host.event("session_switch");
  assert.ok(!(await state(b,view.grant)).ok,"stale grant must not follow a switched desktop into its new session");
  await host.command("off");
  assert.equal((await rows(b.client)).length,0);
  // A separate future, real-plugin instance of the same OS user inherits exactly the explicit
  // host policy. No second per-session link. Revoking the host policy invalidates existing reads.
  await host.command("enable view");
  secondHost=sampleOMP();enroll(secondHost);await secondHost.event("session_start");
  const future=await waitFor("new TUI discovery after one-time host consent",async()=>(await rows(b.client)).find(x=>x.sessionId===secondHost.id));
  const futureLease=await b.client.attach(future,"view");assert.equal(futureLease.canSend,false);
  assert.ok(texts(await b.client.snapshot(futureLease)).includes(desktopText));
  await assert.rejects(b.client.prompt(futureLease,randomUUID(),"read-only check"));
  await host.command("disable");await assert.rejects(b.client.snapshot(futureLease));
  assert.equal(host.received.length,1);assert.equal(secondHost.received.length,0);
  assert.deepEqual(belowTunnel.slice(before),[],"cooperative requests must never fall through to legacy HTTP/takeover routes");
  assert.ok(a.paths.every(p=>p==="/hello" || (p.startsWith(BASE) && !p.includes("takeover"))));
  t.diagnostic("Actual mobile API → paired-context router → "+transport+" → real extension, two observers. No model, takeover, or external relay.");
});
