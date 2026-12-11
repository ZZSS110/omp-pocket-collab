"""Review-only stock-child experiment. No service, app, takeover or generic input route."""
import contextlib, fcntl, hashlib, http.server, json, os, re, signal, socket, stat, subprocess as sp, sys, tempfile, threading, time, uuid
from pathlib import Path

BIN=Path('/gate/omp')
ROOT=Path('/tmp')
PROMPTS=('POCKET-CONTROL-BASELINE','POCKET-NEW-TURN')
ANSWER='OFFLINE-FIXED-ANSWER'
KNOWN='677e13a5741fbb7b5485799f90e2c5493d3aec9cc22ccb98bd8fe81cdac344e7'
stages=[]
trace={}
class Gate(Exception): pass
def req(ok, code):
    if not ok: raise Gate(code)
def mark(k):
    stages.append(k)
    print(json.dumps({'passed':k}),flush=True)
def digest(f):
    with f.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
def process_id(p):
    req(p.poll() is None,'child-exited')
    d=Path('/proc')/str(p.pid)
    # stat field 22 starttime; preceding comm may contain spaces.
    start=(d/'stat').read_text().rsplit(')',1)[1].split()[19]
    req((d/'exe').samefile(BIN),'child-not-verified-executable')
    return p.pid,start
def lock_witness(p, sid,home):
    owner=home/'.omp/run/session-owners'/(sid+'.lock')
    req(str(uuid.UUID(sid))==sid,'invalid-lease-receipt-uuid')
    req(owner.parent.resolve()==owner.parent and owner.parent.is_dir() and not owner.parent.stat().st_mode & 0o077,'lease-dir-unexpected')
    req(owner.is_file(),'lease-sidecar-missing')
    a=owner.lstat()
    req(stat.S_ISREG(a.st_mode) and a.st_uid==os.getuid() and a.st_nlink==1,'lease-sidecar-unexpected')
    d=Path('/proc')/str(p.pid)
    for f in (d/'fd').iterdir():
        try:
            q=f.stat()
            if (q.st_dev,q.st_ino)!=(a.st_dev,a.st_ino):continue
            for line in (d/'fdinfo'/f.name).read_text().splitlines():
                m=re.fullmatch(r'lock:\s+\d+:\s+OFDLCK\s+ADVISORY\s+WRITE\s+-1\s+([a-fA-F\d]+):([a-fA-F\d]+):(\d+)\s+0\s+EOF',line)
                if m and (int(m[1],16),int(m[2],16),int(m[3]))==(os.major(a.st_dev),os.minor(a.st_dev),a.st_ino):
                    return (a.st_dev,a.st_ino)
        except FileNotFoundError:continue
    raise Gate('no-process-bound-stock-session-lock')
def ownership_gate(lock_path):
    f=open(lock_path,'a+b')
    try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:
        f.close()
        return None
    return f
@contextlib.contextmanager
def admit(root,env,wd):
    # Both processes use this identical test-only admission path. Even if the
    # guard breaks, a losing actor can at worst start its own NEW disposable
    # blank worker; it can never receive the first worker's path or resume ID.
    slot=ownership_gate(root/'qa-new-request.lock')
    if slot is None:
        yield None
        return
    with slot:
        private=Path(tempfile.mkdtemp(dir=root,prefix='owned-'))
        req(not list(private.iterdir()),'new-dir-not-empty')
        with (root/'attempt-count').open('a') as log:log.write('new-worker-attempt\n')
        with Worker(env,wd,private) as worker: yield private,worker

def eligibility(x):
    return x in PROMPTS
def text(message):
    c=message.get('content')
    return c if isinstance(c,str) else ''.join(b.get('text','') for b in (c or []) if b.get('type')=='text')
def bounded(n):return min(n,1001)
def safe_text(m):
    c=m.get('content')
    if isinstance(c,str):return c
    req(isinstance(c,list) and all(isinstance(x,dict) and x.get('type')=='text' and isinstance(x.get('text'),str) for x in c),'nontext-authored-content')
    return ''.join(x['text'] for x in c)
def authored(msgs):
    out=[]
    for m in msgs:
        r=m.get('role')
        if r=='custom' and m.get('display') is False and m.get('attribution')=='agent' and m.get('customType')=='memory-recall-changes':continue
        req(r in ('user','assistant') and not m.get('synthetic') and not m.get('toolCalls'),'unexpected-transcript-role')
        if r=='user':req(m.get('attribution','user')=='user','not-authored-by-user')
        if r=='assistant':
            stop=m.get('stopReason')
            trace['last_stop']=stop if stop in ('stop','length','toolUse','error','aborted') else 'other'
            req(stop=='stop' and m.get('provider')=='pocket-fixture' and m.get('model')=='fixed','unexpected-assistant-terminal')
        out.append((r,safe_text(m)))
    return out
class Provider(http.server.BaseHTTPRequestHandler):
    # Scripted *constant* reply in a no-network namespace, not an instruction interpreter.
    # No caller-selected text, tools, paths, remote requests, headers or logs are reflected.
    sent=[]
    active=None
    rejected=0
    def log_message(self,*a):pass
    def reply(self,code,mime,data):
        self.send_response(code);self.send_header('Content-Type',mime);self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_GET(self):
        if self.path!='/v1/models':
            type(self).rejected+=1;trace['http_reject']='other-get';self.reply(404,'application/json',b'{}');return
        trace['models_get']=True
        self.reply(200,'application/json',b'{"object":"list","data":[{"id":"fixed","object":"model","owned_by":"fixture"}]}')
    def do_POST(self):
        trace['post_seen']=True
        try:
            req(self.path=='/v1/chat/completions','path')
            lengths=self.headers.get_all('Content-Length') or []
            enc=self.headers.get_all('Transfer-Encoding') or []
            if enc:
                req(not lengths and len(enc)==1 and enc[0].lower()=='chunked','framing')
                raw=bytearray()
                for _ in range(256):
                    line=self.rfile.readline(24)
                    req(re.fullmatch(rb'[0-9a-fA-F]{1,8}\r\n',line),'chunk-size')
                    n=int(line.strip(),16)
                    if not n:
                        req(self.rfile.readline(3)==b'\r\n','trailer');break
                    req(len(raw)+n<=1_000_000,'body-limit')
                    block=self.rfile.read(n);req(len(block)==n and self.rfile.read(2)==b'\r\n','short-body');raw.extend(block)
                else:raise Gate('chunks-limit')
            else:
                req(len(lengths)==1 and re.fullmatch('[0-9]{1,7}',lengths[0]),'framing')
                n=int(lengths[0]);req(0<n<=1_000_000,'body-limit')
                raw=self.rfile.read(n);req(len(raw)==n,'short-body')
            v=json.loads(raw)
            mime,data,mode=self.answer(v)
        except Exception as e:
            cls=type(self);cls.rejected+=1
            trace['http_reject']=str(e) if isinstance(e,Gate) else 'syntax'
            self.reply(400,'application/json',b'{"error":{"message":"fixture rejected request"}}');return
        phase=type(self).active;type(self).sent.append(phase)
        self.reply(200,mime,data);trace['http_delivered']=mode
    @classmethod
    def answer(cls,v):
        req(isinstance(v,dict) and v.get('model')=='fixed','model')
        req(cls.active in PROMPTS and cls.active not in cls.sent,'not-armed')
        req(not v.get('tools') and not v.get('functions'),'tools-advertised')
        ms=v.get('messages');req(isinstance(ms,list) and 1<=len(ms)<=256 and all(isinstance(m,dict) and m.get('role') in ('system','developer','user') for m in ms),'role')
        # Stock may wrap or augment the provider prompt. Original RPC messages + physical
        # active-branch journal must independently contain the two exact authored strings.
        qs=[text(m) for m in ms if m.get('role')=='user']
        req(sum(x.count(cls.active) for x in qs)==1 and all(other not in x for other in PROMPTS if other!=cls.active for x in qs),'marker')
        req(type(v.get('stream',False)) is bool,'stream-flag')
        usage={'prompt_tokens':10,'completion_tokens':5,'total_tokens':15}
        base={'id':'chatcmpl-offline','created':0,'model':'fixed'}
        if v.get('stream'):
            def event(choices,**extra):return 'data: '+json.dumps(dict(base,object='chat.completion.chunk',choices=choices,**extra))+'\n\n'
            data=event([{'index':0,'delta':{'role':'assistant','content':ANSWER},'finish_reason':None}])+event([{'index':0,'delta':{},'finish_reason':'stop'}])+event([],usage=usage)+'data: [DONE]\n\n'
            return 'text/event-stream',data.encode(),'sse'
        obj=dict(base,object='chat.completion',choices=[{'index':0,'message':{'role':'assistant','content':ANSWER},'finish_reason':'stop'}],usage=usage)
        return 'application/json',json.dumps(obj).encode(),'json'
def receipt(v):
    st=v.get('status')
    req(st in ('completed','aborted','error') and type(v.get('agentInvoked')) is bool and type(v.get('sessionSettled')) is bool,'malformed-prompt-result')
    out={'status':st,'invoked':v['agentInvoked'],'settled':v['sessionSettled']}
    err=v.get('error')
    if isinstance(err,dict):
        http=err.get('httpStatus');out['http']=http if type(http) is int and 100<=http<=599 else None
        out['model_matches']=err.get('model')=='fixed';out['provider_matches']=err.get('provider')=='pocket-fixture'
    return out
class Worker:
    def __init__(self,env,cwd,dir=None):
        args=[str(BIN),'--mode','rpc-ui','--no-tools','--no-pty','--offline','--cwd',str(cwd),'--model','pocket-fixture/fixed','--system-prompt','Return the fixed synthetic response.','--thinking','off']
        if dir is not None:args+=['--session-dir',str(dir)]
        self.p=sp.Popen(args,env=env,cwd=cwd,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL)
        self.pin=process_id(self.p);self.ticket=None;self.result=None;self.late=False
    def __enter__(self):return self
    def __exit__(self,*_):
        self.p.stdin.close()
        try:self.p.wait(3)
        except sp.TimeoutExpired:
            self.p.terminate()
            try:self.p.wait(3)
            except sp.TimeoutExpired:self.p.kill();self.p.wait(3)
        self.p.stdout.close()
    def rpc(self,kind,**kw):
        req(kind in ('prompt','get_state','get_messages','get_tree','set_session_name','new_session'),'unknown-rpc')
        if kind=='prompt':req(set(kw)=={'message'} and eligibility(kw.get('message')) and self.ticket is None,'not-test-prompt')
        if kind=='new_session':req(not kw and getattr(self,'permitted_blank_rotation',False),'new-session-not-fresh');self.permitted_blank_rotation=False
        if kind=='set_session_name':req(kw=={'name':'Disposable Linux QA'},'not-test-name')
        req(process_id(self.p)==self.pin,'child-instance-changed')
        q=uuid.uuid4().hex
        if kind=='prompt':self.ticket=q
        self.p.stdin.write((json.dumps({'id':q,'type':kind,**kw})+'\n').encode());self.p.stdin.flush()
        for _ in range(1000):
            line=self.p.stdout.readline(4_000_001)
            req(line and len(line)<4_000_001,'bad-rpc-frame')
            v=json.loads(line)
            if self.ticket and v.get('id')==self.ticket:
                if v.get('type')=='prompt_result':
                    req(self.result is None,'duplicate-prompt-result');self.result=receipt(v);trace['prompt_result']=self.result
                if v.get('type')=='response' and v.get('success') is False:
                    self.late=True;trace['prompt_refused']=True
            if v.get('type')=='response' and v.get('id')==q:
                req(v.get('success') is True and v.get('command')==kind,'stock-refused-'+kind)
                return v.get('data',{})
        raise Gate('rpc-frame-budget')
def state(w):
    s=w.rpc('get_state')
    i=s['sessionId']; req(str(uuid.UUID(i))==i,'invalid-stock-id')
    req(s['model']['provider']=='pocket-fixture' and s['model']['id']=='fixed' and not s['dumpTools'],'not-isolated-model')
    return s, i, Path(s['sessionFile'])
def journal(w, sessiondir, wd, marker):
    s,i,p=state(w)
    req(p.is_absolute() and p.parent==sessiondir and p.name.endswith('_'+i+'.jsonl'),'invalid-allocated-path')
    w.rpc('set_session_name',name='Disposable Linux QA') # avoid assistant-generated titles, not proof of persistence
    Provider.active=marker;trace.update({'turn':'control' if marker==PROMPTS[0] else 'owned','post_seen':False,'http_delivered':'none','http_reject':'none','prompt_result':'none'})
    try:
        w.rpc('prompt',message=marker);trace['admitted']=True
        for _ in range(140):
            _s,si,pp=state(w);req(si==i and pp==p,'changed-session')
            trace['message_count']=bounded(_s['messageCount']);trace['file_present']=p.is_file()
            if w.result and (w.result['status']!='completed' or not w.result['invoked']):raise Gate('prompt-terminal-not-success')
            if w.late:raise Gate('prompt-late-failure')
            if w.result and _s.get('isStreaming') is False and _s.get('isSettled') is True and p.is_file():
                msgs=w.rpc('get_messages')['messages']
                req(authored(msgs)==[('user',marker),('assistant',ANSWER)],'completed-wrong-rpc-turn')
                break
            time.sleep(.15)
        else:
            if not w.result:raise Gate('terminal-result-not-observed')
            raise Gate('result-without-settled-file')
    finally:Provider.active=None
    st=p.lstat()
    req(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1 and p.resolve()==p and st.st_size<=1_000_000,'invalid-stock-journal')
    physical=p.read_bytes().splitlines(keepends=True)
    req(len(physical)>=3 and len(physical[0])==256 and physical[0].endswith(b'\n'),'invalid-stock-title-slot-length')
    rows=[json.loads(line) for line in physical]
    title=rows.pop(0)
    req(set(title)=={'type','v','title','updatedAt','pad','source'} and title['type']=='title' and title['v']==1 and title['source']=='user' and title['title']=='Disposable Linux QA' and isinstance(title['updatedAt'],str) and re.fullmatch(' *',title['pad']),'invalid-title-slot')
    req(sum(r.get('type')=='session' for r in rows)==1 and not any(r.get('type')=='title' for r in rows),'unexpected-journal-framing')
    h=rows[0]
    req(h['type']=='session' and h['id']==i and h['cwd']==str(wd) and all(k not in h for k in ['parentSession','forkTrigger','branchOf','continuationOf','forkedAt']),'foreign-header')
    entries=authored([r['message'] for r in rows if r.get('type')=='message'])
    req(entries==[('user',marker),('assistant',ANSWER)],'wrong-durable-messages')
    leaf=w.rpc('get_tree')['leafId']
    req(isinstance(leaf,str) and bool(leaf),'no-active-leaf')
    indexed={r['id']:r for r in rows[1:] if isinstance(r.get('id'),str)}
    rev=[];seen=set();cursor=leaf
    while cursor is not None:
        req(cursor in indexed and cursor not in seen,'invalid-leaf-ancestry')
        row=indexed[cursor];seen.add(cursor)
        if row.get('type')=='message':rev.append(row['message'])
        cursor=row.get('parentId')
    req(authored(list(reversed(rev)))==entries,'wrong-persisted-branch')
    return i,p,leaf
def lease(env,wd,sid,held):
    p=sp.run([BIN,'session','lease','--json','--',sid],stdin=sp.DEVNULL,capture_output=True,env=env,cwd=wd,timeout=18)
    req(p.returncode==0 and json.loads(p.stdout)=={'held':[sid] if held else [],'unknown':[]},'lease-cli-mismatch')
def blank_rows(raw,i,wd):
    lines=raw.splitlines(keepends=True)
    req(len(lines)>=2 and len(lines[0])==256 and all(ln.endswith(b'\n') for ln in lines),'blank-journal-framing')
    t,h,*rows=[json.loads(line) for line in lines]
    req(set(t)=={'type','v','title','updatedAt','pad'} and t['type']=='title' and t['v']==1 and t['title']=='' and isinstance(t['updatedAt'],str) and re.fullmatch(' *',t['pad']),'blank-title-not-empty')
    req(set(h)=={'type','version','id','timestamp','cwd'} and h['type']=='session' and h['version']==3 and h['id']==i and h['cwd']==str(wd) and isinstance(h['timestamp'],str),'blank-wrong-header')
    seen=set();types=set();leaf=None
    for r in rows:
        k=r.get('type')
        req(k in ('thinking_level_change','service_tier_change') and k not in types,'blank-not-just-metadata')
        fields={'thinkingLevel','configured'} if k=='thinking_level_change' else {'serviceTier'}
        req(not (set(r)-{'type','id','parentId','runtime','timestamp'}-fields) and fields<=set(r),'blank-metadata-fields')
        if k=='thinking_level_change':req(all(r[f] in (None,'off') for f in fields),'blank-non-fixture-thinking')
        else:req(r['serviceTier'] is None or r['serviceTier']=={},'blank-non-fixture-tier')
        req(isinstance(r.get('timestamp'),str) and isinstance(r.get('id'),str) and bool(r['id']) and r['id'] not in seen and 'parentId' in r and r['parentId']==leaf,'blank-nonlinear-ancestry')
        if 'runtime' in r:
            req(isinstance(r['runtime'],dict) and r['runtime'].get('version')=='19.4.11' and set(r['runtime'])<={'version','branch','commit','diff','label'},'blank-runtime')
        leaf=r['id'];seen.add(leaf);types.add(k)
    return leaf
def blank_lane(root,env,wd,home):
    private=Path(tempfile.mkdtemp(dir=root,prefix='blank-'))
    req(not list(private.iterdir()),'blank-precondition-directory')
    with Worker(env,wd,private) as w:
        s,initial,unused=state(w)
        req(unused.parent==private and not list(private.glob('*.jsonl')) and s['messageCount']==0 and s['isStreaming'] is False and w.rpc('get_messages')['messages']==[],'blank-initial-not-empty')
        mark('startup-empty-allocated-not-materialized')
        w.permitted_blank_rotation=True
        data=w.rpc('new_session')
        req(data=={'cancelled':False},'stock-new-session-cancelled')
        s,i,p=state(w)
        req(i!=initial and p!=unused and p.parent==private and p.name.endswith('_'+i+'.jsonl') and p.resolve()==p,'blank-rotation-identity')
        mark('explicit-new-session-rotated-within-private-directory')
        # Never open candidates by user-controlled path; restrict to a newly-created directory.
        last=None
        for _ in range(40):
            s,cur,file=state(w);req((cur,file)==(i,p) and s['messageCount']==0 and not s['isStreaming'] and w.rpc('get_messages')['messages']==[],'blank-identity-or-contents-changed')
            if not p.exists():time.sleep(.075);continue
            st=p.lstat()
            req(stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_uid==os.getuid() and st.st_size<=128_000 and list(private.glob('*.jsonl'))==[p],'blank-unexpected-files')
            raw=p.read_bytes()
            if not raw.endswith(b'\n'):time.sleep(.075);continue
            leaf=blank_rows(raw,i,wd)
            if leaf!=w.rpc('get_tree')['leafId']:last=None;time.sleep(.075);continue
            now=(st.st_dev,st.st_ino,hashlib.sha256(raw).digest(),leaf)
            if last==now:break
            last=now;time.sleep(.075)
        else:raise Gate('blank-journal-tree-never-settled')
        mark('exact-new-empty-journal-matches-current-rpc-branch')
        lease(env,wd,i,True);lock=lock_witness(w.p,i,home)
        req(process_id(w.p)==w.pin and lock_witness(w.p,i,home)==lock and state(w)[1:]==(i,p),'blank-lease-binding-changed')
        mark('same-live-blank-child-stock-ofd-and-cli-lease')
    lease(env,wd,i,False)
    req(hashlib.sha256(p.read_bytes()).digest()==now[2],'blank-journal-changed-on-exit')
    mark('empty-journal-preserved-and-lease-released-after-exit')
def main():
    req(os.geteuid()!=0 and ROOT.is_dir() and str(BIN)=='/gate/omp' and digest(BIN)==KNOWN,'not-verified-nonroot-fixture')
    req({name for _,name in socket.if_nameindex()}=={'lo'},'not-offline')
    req(Path('/proc/self/status').read_text().split('NoNewPrivs:')[1].split()[0]=='1','privilege-guard')
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='private-',dir=ROOT) as d, http.server.HTTPServer(('127.0.0.1',0),Provider) as srv:
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        root=Path(d); home=root/'home'; wd=root/'project';tmp=root/'tmp'
        for path in [home,wd,tmp]:path.mkdir(mode=0o700)
        agent=home/'.omp/agent';agent.mkdir(parents=True,mode=0o700)
        env={'HOME':str(home),'TMPDIR':str(tmp),'PATH':'/usr/local/bin:/usr/bin:/bin','TERM':'dumb','LANG':'C.UTF-8','DO_NOT_TRACK':'1','BUN_CONFIG_NO_INSTALL':'1','GIT_CEILING_DIRECTORIES':str(root)}
        (agent/'config.yml').write_text('autoResume: true\n')
        (agent/'models.yml').write_text(json.dumps({'providers':{'pocket-fixture':{'baseUrl':'http://127.0.0.1:%d/v1'%srv.server_port,'auth':'none','api':'openai-completions','models':[{'id':'fixed','name':'Fixed fixture','reasoning':False,'input':['text'],'cost':{'input':0,'output':0,'cacheRead':0,'cacheWrite':0},'contextWindow':32768,'maxTokens':64}]}}}))
        blank_failure=None
        try:blank_lane(root,env,wd,home)
        except TimeoutError:raise
        except Exception as e:
            blank_failure=str(e) if isinstance(e,Gate) else type(e).__name__;trace['blank_blocked']=blank_failure
            print(json.dumps({'blank_lane':'BLOCKED','at':blank_failure}),flush=True)
        with Worker(env,wd) as seed:
            s,_,p=state(seed); req(s['messageCount']==0 and p.is_relative_to(home),'unexpected-lure-location')
            sid,old,oldleaf=journal(seed,p.parent,wd,PROMPTS[0])
        lease(env,wd,sid,False)
        # Control: a plain launch in this same workspace really DOES resume the lure.
        with Worker(env,wd) as plain:
            _,pid,path=state(plain)
            req(pid==sid and path==old and plain.rpc('get_tree')['leafId']==oldleaf,'auto-resume-positive-control-failed')
            req(authored(plain.rpc('get_messages')['messages'])==[('user',PROMPTS[0]),('assistant',ANSWER)],'default-control-transcript')
        mark('ordinary-autoResume-positive-control-on-real-lure')
        oldhash=digest(old)
        with admit(root,env,wd) as accepted:
            req(accepted is not None,'cannot-reserve-adapter-slot')
            private,w=accepted
            s,new,alloc=state(w)
            req(new!=sid and alloc.parent==private and s['messageCount']==0 and not s['isStreaming'] and w.rpc('get_messages')['messages']==[],'not-a-blank-fresh-worker')
            mark('retained-child-fresh-unlike-control')
            rid,ref,leaf=journal(w,private,wd,PROMPTS[1]); req(rid==new,'moved-on-prompt')
            lock=lock_witness(w.p,new,home);lease(env,wd,new,True)
            mark('same-live-child-persisted-id-file-branch-and-observable-stock-OFD-sidecar')
            before=digest(ref)
            # Do not print PIDs, IDs, inodes, messages, prompt_result.error.message, filesystem contents or raw provider data.
            # Separate process uses the same reviewed nonblocking test admission function.
            # It MUST exit at contention BEFORE any OMP construction or RPC.
            other=sp.run([sys.executable,'-I','-B',__file__,'second-admission',str(root)],capture_output=True,env=env,cwd=wd,timeout=5)
            req(other.returncode==73 and other.stdout==b'BUSY_BEFORE_WORKER\n','second-request-was-not-rejected')
            s,check_id,check_ref=state(w)
            req((check_id,check_ref)==(new,ref) and w.rpc('get_tree')['leafId']==leaf and lock_witness(w.p,new,home)==lock,'first-worker-binding-changed')
            req(digest(ref)==before and list(private.glob('*.jsonl'))==[ref] and digest(old)==oldhash and Provider.sent==list(PROMPTS) and not Provider.rejected and (root/'attempt-count').read_text()=='new-worker-attempt\n','unexpected-write-after-reject')
            mark('test-adapter-second-process-rejected-before-stock-spawn-no-new-turn-or-sibling')
        lease(env,wd,new,False)
        req(ref.is_file() and digest(ref)==before and digest(old)==oldhash,'journal-changed-on-exit')
        mark('stock-lease-released-after-original-child-exit-and-transcript-preserved')
        srv.shutdown()
        req(blank_failure is None,'blank-receipt-gate-not-passed')
if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[1]=='second-admission':
        root=Path(sys.argv[2])
        req(root.parent==Path('/tmp') and root.name.startswith('private-') and root.resolve()==root and root.stat().st_uid==os.getuid(),'unexpected-test-root')
        with admit(root,dict(os.environ),root/'project') as child:
            if child is None:print('BUSY_BEFORE_WORKER');sys.exit(73)
        sys.exit(74)
    try:
        signal.signal(signal.SIGALRM,lambda *_: (_ for _ in ()).throw(TimeoutError('test-time-budget')))
        signal.alarm(305)
        main()
    except BaseException as error:
        code=str(error) if isinstance(error,(Gate,TimeoutError)) and re.fullmatch('[a-z0-9-]+',str(error)) else type(error).__name__
        print(json.dumps({'status':'BLOCKED','at':code,'passed':stages,'redacted':trace,'production_ready':False}),flush=True);sys.exit(1)
    print(json.dumps({'status':'PASS_TEST_ADAPTER_ONLY','passed':stages,'dormant_resume':False,'production_ready':False}))

