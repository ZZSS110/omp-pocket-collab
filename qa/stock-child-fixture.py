"""Review-only stock-child experiment. No service, app, takeover or generic input route."""
import contextlib, fcntl, hashlib, http.server, json, os, re, signal, socket, stat, subprocess as sp, sys, tempfile, threading, time, uuid
from pathlib import Path

BIN=Path('/gate/omp')
ROOT=Path('/tmp')
PROMPTS=('POCKET-CONTROL-BASELINE','POCKET-NEW-TURN')
ANSWER='OFFLINE-FIXED-ANSWER'
KNOWN='677e13a5741fbb7b5485799f90e2c5493d3aec9cc22ccb98bd8fe81cdac344e7'
stages=[]
def req(ok, code):
    if not ok: raise RuntimeError(code)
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
    owner=home/'.omp/run/session-owners'/sid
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
    raise RuntimeError('no-process-bound-stock-session-lock')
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
class Provider(http.server.BaseHTTPRequestHandler):
    # Reject all unanticipated traffic. No logging of request content or headers.
    sent=[]
    rejected=0
    def log_message(self,*a):pass
    def do_GET(self):
        # Never mirror/filter inbound URLs or call upstream.
        self.send_error(404)
    def do_POST(self):
        try:
            n=int(self.headers.get('Content-Length','0'))
            req(0<n<=1_000_000 and self.path=='/v1/chat/completions','bad-http')
            v=json.loads(self.rfile.read(n))
            qs=[text(m) for m in v['messages'] if m.get('role')=='user']
            req(len(qs)==1 and qs[0] in PROMPTS and qs[0] not in self.sent and v.get('model')=='fixed' and v.get('stream') is True and not v.get('tools'),'bad-prompt')
        except Exception:
            type(self).rejected+=1
            self.send_error(400)
            return
        self.sent.append(qs[0])
        def chunk(delta,finish=None):
            return 'data: '+json.dumps({'id':'cmpl-local-test','object':'chat.completion.chunk','created':1,'model':'fixed','choices':[{'index':0,'delta':delta,'finish_reason':finish}]})+'\n\n'
        raw=(chunk({'role':'assistant','content':ANSWER})+chunk({},'stop')+'data: [DONE]\n\n').encode()
        self.send_response(200); self.send_header('Content-Type','text/event-stream'); self.send_header('Content-Length',str(len(raw))); self.end_headers(); self.wfile.write(raw)
class Worker:
    def __init__(self,env,cwd,dir=None):
        args=[str(BIN),'--mode','rpc-ui','--no-tools','--no-pty','--offline','--cwd',str(cwd),'--model','pocket-fixture/fixed','--system-prompt','Return the fixed synthetic response.','--thinking','off']
        if dir is not None:args+=['--session-dir',str(dir)]
        self.p=sp.Popen(args,env=env,cwd=cwd,stdin=sp.PIPE,stdout=sp.PIPE,stderr=sp.DEVNULL)
        self.pin=process_id(self.p)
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
        req(kind in ('prompt','get_state','get_messages','get_tree','set_session_name'),'unknown-rpc')
        if kind=='prompt':req(eligibility(kw.get('message')),'not-test-prompt')
        if kind=='set_session_name':req(kw=={'name':'Disposable Linux QA'},'not-test-name')
        req(process_id(self.p)==self.pin,'child-instance-changed')
        q=uuid.uuid4().hex
        self.p.stdin.write((json.dumps({'id':q,'type':kind,**kw})+'\n').encode());self.p.stdin.flush()
        for _ in range(1000):
            line=self.p.stdout.readline(4_000_001)
            req(line and len(line)<4_000_001,'bad-rpc-frame')
            v=json.loads(line)
            if v.get('type')=='response' and v.get('id')==q:
                req(v.get('success') is True and v.get('command')==kind,'stock-refused-'+kind)
                return v.get('data',{})
        raise RuntimeError('rpc-frame-budget')
def state(w):
    s=w.rpc('get_state')
    i=s['sessionId']; req(str(uuid.UUID(i))==i,'invalid-stock-id')
    req(s['model']['provider']=='pocket-fixture' and s['model']['id']=='fixed' and not s['dumpTools'],'not-isolated-model')
    return s, i, Path(s['sessionFile'])
def journal(w, sessiondir, wd, marker):
    s,i,p=state(w)
    req(p.is_absolute() and p.parent==sessiondir and p.name.endswith('_'+i+'.jsonl'),'invalid-allocated-path')
    w.rpc('set_session_name',name='Disposable Linux QA') # avoid assistant-generated titles, not proof of persistence
    w.rpc('prompt',message=marker)
    for _ in range(120):
        _s,si,pp=state(w); req(si==i and pp==p,'changed-session')
        if _s.get('isStreaming') is False and p.is_file() and _s['messageCount']==2:
            msgs=w.rpc('get_messages')['messages']
            if [(m.get('role'),text(m)) for m in msgs]==[('user',marker),('assistant',ANSWER)]:
                break
        time.sleep(.15)
    else:raise RuntimeError('stock-persisted-turn-not-observed')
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
    entries=[(r['message']['role'],text(r['message'])) for r in rows if r.get('type')=='message']
    req(entries==[('user',marker),('assistant',ANSWER)],'wrong-durable-messages')
    leaf=w.rpc('get_tree')['leafId']
    req(isinstance(leaf,str) and bool(leaf),'no-active-leaf')
    indexed={r['id']:r for r in rows[1:] if isinstance(r.get('id'),str)}
    rev=[];seen=set();cursor=leaf
    while cursor is not None:
        req(cursor in indexed and cursor not in seen,'invalid-leaf-ancestry')
        row=indexed[cursor];seen.add(cursor)
        if row.get('type')=='message':rev.append((row['message']['role'],text(row['message'])))
        cursor=row.get('parentId')
    req(list(reversed(rev))==entries,'wrong-persisted-branch')
    return i,p,leaf
def lease(env,wd,sid,held):
    p=sp.run([BIN,'session','lease','--json','--',sid],stdin=sp.DEVNULL,capture_output=True,env=env,cwd=wd,timeout=18)
    req(p.returncode==0 and json.loads(p.stdout)=={'held':[sid] if held else [],'unknown':[]},'lease-cli-mismatch')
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
        (agent/'models.yml').write_text(json.dumps({'providers':{'pocket-fixture':{'baseUrl':'http://127.0.0.1:%d/v1'%srv.server_port,'apiKey':'synthetic-local-only','api':'openai-completions','models':[{'id':'fixed','name':'Fixed fixture','reasoning':False,'input':['text'],'cost':{'input':0,'output':0,'cacheRead':0,'cacheWrite':0},'contextWindow':32768,'maxTokens':64}]}}}))
        with Worker(env,wd) as seed:
            s,_,p=state(seed); req(s['messageCount']==0 and p.is_relative_to(home),'unexpected-lure-location')
            sid,old,oldleaf=journal(seed,p.parent,wd,PROMPTS[0])
        lease(env,wd,sid,False)
        # Control: a plain launch in this same workspace really DOES resume the lure.
        with Worker(env,wd) as plain:
            _,pid,path=state(plain)
            req(pid==sid and path==old and plain.rpc('get_tree')['leafId']==oldleaf,'auto-resume-positive-control-failed')
            req([text(m) for m in plain.rpc('get_messages')['messages']]==[PROMPTS[0],ANSWER],'default-control-transcript')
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
            print(json.dumps({'observed_synthetic_only':{'pid':w.pin[0],'start_ticks':w.pin[1],'session_id':new,'journal_sha256':before,'journal_inode':ref.stat().st_ino,'active_leaf':leaf,'lease_inode':lock[1]}}),flush=True)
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
        code=str(error) if isinstance(error,(RuntimeError,TimeoutError)) and re.fullmatch('[a-z0-9-]+',str(error)) else type(error).__name__
        print(json.dumps({'status':'BLOCKED','at':code,'passed':stages,'production_ready':False}),flush=True);sys.exit(1)
    print(json.dumps({'status':'PASS_TEST_ADAPTER_ONLY','passed':stages,'dormant_resume':False,'production_ready':False}))

