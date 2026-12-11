"""Review-only stock-child experiment. No service, app, takeover or generic input route."""
import datetime, contextlib, fcntl, hashlib, http.server, json, os, re, signal, socket, stat, subprocess as sp, sys, tempfile, threading, time, uuid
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
        self.clean_exit=False;self.pin=process_id(self.p);self.ticket=None;self.result=None;self.late=False
    def __enter__(self):return self
    def __exit__(self,*_):
        self.p.stdin.close()
        try:self.p.wait(3)
        except sp.TimeoutExpired:
            self.p.terminate()
            try:self.p.wait(3)
            except sp.TimeoutExpired:self.p.kill();self.p.wait(3)
        self.p.stdout.close();self.clean_exit=self.p.returncode==0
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
def iso(v):
    if not isinstance(v,str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z',v):return False
    try:datetime.datetime.fromisoformat(v);return True
    except ValueError:return False
def parse_line(b):
    def nodup(items):
        out={}
        for k,v in items:req(k not in out,'duplicate-object-field');out[k]=v
        return out
    return json.loads(b,object_pairs_hook=nodup)
def kind(r):
    if not isinstance(r,dict):return 'other'
    k=r.get('type')
    if k=='custom':return {'session_activation':'session_activation','session_exit':'session_exit'}.get(r.get('customType') if isinstance(r.get('customType'),str) else None,'other')
    return k if k in ('thinking_level_change','service_tier_change','message') else 'other'
def record_kinds(label,rows):
    out=[kind(r) for r in rows[:9]]
    trace[label+'_kinds']=out;trace[label+'_count']=bounded(len(rows));trace[label+'_duplicate_kind']=len(set(out))!=len(out)
def metadata(rows,parent=None,phase='blank',seen=()):
    # Compiled .11 + empty build-label environment emits {version} only.
    # Never accept generic custom data, arbitrary selector contents, tools or user messages.
    common={'type','id','parentId','timestamp','runtime'};seen=set(seen);order=-1
    known=['session_activation','thinking_level_change','service_tier_change']
    record_kinds(phase,rows)
    req(len(rows)<=3,'metadata-sequence-limit')
    for r in rows:
        k=kind(r);req(k in known and known.index(k)>order,'not-exact-startup-metadata');order=known.index(k)
        fields={'session_activation':{'customType'},'thinking_level_change':{'thinkingLevel','configured'},'service_tier_change':{'serviceTier'}}[k]
        req(set(r)==common|fields and r['runtime']=={'version':'19.4.11'} and iso(r['timestamp']),'startup-metadata-fields')
        req(isinstance(r['id'],str) and re.fullmatch('[a-f0-9]{8,32}',r['id']) and r['id'] not in seen and r['parentId']==parent,'startup-metadata-ancestry')
        if k=='session_activation':req(r['customType']=='session_activation','not-activation')
        elif k=='thinking_level_change':req(all(r[f] in (None,'off') for f in fields),'not-fixture-thinking')
        else:req(r['serviceTier'] is None,'not-fixture-tier')
        parent=r['id'];seen.add(parent)
    return parent
def blank_rows(raw,i,wd):
    lines=raw.splitlines(keepends=True)
    req(2<=len(lines)<=12 and len(lines[0])==256 and all(ln.endswith(b'\n') for ln in lines),'blank-journal-framing')
    t,h,*rows=[parse_line(line) for line in lines]
    req(set(t)=={'type','v','title','updatedAt','pad'} and t['type']=='title' and type(t['v']) is int and t['v']==1 and t['title']=='' and iso(t['updatedAt']) and isinstance(t['pad'],str) and re.fullmatch(' *',t['pad']),'blank-title-not-empty')
    req(set(h)=={'type','version','id','timestamp','cwd'} and h['type']=='session' and type(h['version']) is int and h['version']==3 and h['id']==i and h['cwd']==str(wd) and iso(h['timestamp']),'blank-wrong-header')
    return metadata(rows)
def safe_journal(p):
    st=p.lstat();req(stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1 and st.st_size<=1_000_000 and p==p.resolve(),'invalid-stock-journal')
    return p.read_bytes()
def suffix(before,after):
    req(len(before)<=len(after)<=1_000_000 and after.startswith(before) and before.endswith(b'\n') and after.endswith(b'\n'),'journal-prefix-changed')
    return [parse_line(line) for line in after[len(before):].splitlines()]
def exact_exit(before,after,leaf):
    rows=suffix(before,after);record_kinds('teardown',rows)
    if not rows:return leaf
    req(len(rows)==1,'unexpected-exit-tail')
    r=rows[0];req(isinstance(r,dict) and set(r)=={'type','customType','data','id','parentId','timestamp','runtime'} and kind(r)=='session_exit' and r['parentId']==leaf and
        r['runtime']=={'version':'19.4.11'} and iso(r['timestamp']) and isinstance(r['id'],str) and re.fullmatch('[a-f0-9]{8,32}',r['id']),'unexpected-exit-metadata')
    req(r['id'] not in {parse_line(line).get('id') for line in before.splitlines()},'reused-exit-entry')
    d=r['data'];req(isinstance(d,dict) and set(d)=={'reason','kind','recordedAt'} and d['kind']=='normal' and d['reason'] in ('dispose','manual') and iso(d['recordedAt']),'unexpected-exit-data')
    return r['id']
def header_ok(raw,sid,wd,p):
    h=parse_line(raw.splitlines()[1]);return set(h)=={'type','version','id','timestamp','cwd'} and h['type']=='session' and h['version']==3 and h['id']==sid and h['cwd']==str(wd) and iso(h['timestamp']) and p.name==h['timestamp'].replace(':','-').replace('.','-')+'_'+sid+'.jsonl'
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
            tree=w.rpc('get_tree');nodes=tree['tree'];from_rpc=[]
            while nodes:
                req(len(nodes)==1 and len(from_rpc)<3 and set(nodes[0])=={'entry','children'},'blank-tree-not-linear')
                from_rpc.append(nodes[0]['entry']);nodes=nodes[0]['children'];req(isinstance(nodes,list),'blank-tree-not-linear')
            if tree['leafId']!=leaf or from_rpc!=[parse_line(line) for line in raw.splitlines()[2:]]:last=None;time.sleep(.075);continue
            req(header_ok(raw,i,wd,p),'blank-file-not-header-time')
            now=(st.st_dev,st.st_ino,hashlib.sha256(raw).digest(),leaf)
            if last==now:break
            last=now;time.sleep(.075)
        else:raise Gate('blank-journal-tree-never-settled')
        mark('exact-new-empty-journal-matches-current-rpc-branch')
        lease(env,wd,i,True);lock=lock_witness(w.p,i,home)
        req(process_id(w.p)==w.pin and lock_witness(w.p,i,home)==lock and state(w)[1:]==(i,p),'blank-lease-binding-changed')
        mark('same-live-blank-child-stock-ofd-and-cli-lease')
    req(w.clean_exit,"blank-abnormal-exit");lease(env,wd,i,False)
    req(hashlib.sha256(p.read_bytes()).digest()==now[2],'blank-journal-changed-on-exit')
    mark('empty-journal-preserved-and-lease-released-after-exit')
def lane_env(root,srv):
    home=root/'home'; wd=root/'project';tmp=root/'tmp'
    for path in [home,wd,tmp]:path.mkdir(mode=0o700)
    agent=home/'.omp/agent';agent.mkdir(parents=True,mode=0o700)
    env={'HOME':str(home),'TMPDIR':str(tmp),'PATH':'/usr/local/bin:/usr/bin:/bin','TERM':'dumb','LANG':'C.UTF-8','DO_NOT_TRACK':'1','BUN_CONFIG_NO_INSTALL':'1','GIT_CEILING_DIRECTORIES':str(root)}
    (agent/'config.yml').write_text('autoResume: true\n')
    (agent/'models.yml').write_text(json.dumps({'providers':{'pocket-fixture':{'baseUrl':'http://127.0.0.1:%d/v1'%srv.server_port,'auth':'none','api':'openai-completions','models':[{'id':'fixed','name':'Fixed fixture','reasoning':False,'input':['text'],'cost':{'input':0,'output':0,'cacheRead':0,'cacheWrite':0},'contextWindow':32768,'maxTokens':64}]}}}))
    # RPC uses pipes (no terminal id), so stock continueRecent falls back
    # to the most-recent nonempty cwd session. Keep it that way for parity.
    # The control must prove itself on this selector, not on a supplied --resume id.
    cfg=sp.run([BIN,'config','get','autoResume','--json'],env=env,cwd=wd,stdin=sp.DEVNULL,capture_output=True,timeout=12)
    trace['auto_resume_effective']=cfg.returncode==0 and json.loads(cfg.stdout).get('value') is True
    req(trace['auto_resume_effective'],'fixture-auto-resume-not-effective')
    return env,wd,home

def seed_worker(env,wd,home):
    with Worker(env,wd) as seed:
        s,_,p=state(seed); req(s['messageCount']==0 and p.is_relative_to(home),'unexpected-lure-location')
        sid,old,leaf=journal(seed,p.parent,wd,PROMPTS[0]);before=safe_journal(old)
    req(seed.clean_exit,'seed-abnormal-exit');lease(env,wd,sid,False)
    after=safe_journal(old);exit_leaf=exact_exit(before,after,leaf)
    mark('seed-completed-and-closed-with-exact-branch')
    return sid,old,leaf,exit_leaf,after

def control(root,env,wd,home):
    sid,old,oldleaf,startleaf,oldbytes=seed_worker(env,wd,home)
    oldheader=parse_line(oldbytes.splitlines()[1]);baseline_ids={parse_line(k).get('id') for k in oldbytes.splitlines()[1:]}
    entries=lambda:[('user',PROMPTS[0]),('assistant',ANSWER)]
    # Isolated HOME, one journal in the default workspace bucket, and no
    # same-terminal breadcrumb because both children's stdin is a pipe.
    trace['default_candidate_count']=bounded(len(list(old.parent.glob('*.jsonl'))))
    trace['candidate_is_persisted_seed']=list(old.parent.glob('*.jsonl'))==[old]
    trace['terminal_breadcrumb_available']=bool(list((home/'.omp/agent/terminal-sessions').glob('*')))
    with Worker(env,wd) as plain:
        _,rid,path=state(plain);tree=plain.rpc('get_tree');leaf=tree['leafId'];msgs=plain.rpc('get_messages')['messages']
        trace.update({'same_id':rid==sid,'same_path':path==old,'same_leaf':leaf==oldleaf,'same_header':False,'exact_transcript':False,'seed_leaf_ancestor':False,'exact_metadata_suffix':False})
        trace['exact_transcript']=authored(msgs)==entries()
        if rid==sid and path==old and old.is_file():
            # No prior promise that startup has completed disk mirroring; poll only
            # this known, previously validated local file. Unknown rows always fail.
            for _ in range(30):
                after=safe_journal(old);rows=suffix(oldbytes,after);header=parse_line(after.splitlines()[1])
                trace['same_header']=header==oldheader and header.get('id')==sid and header.get('cwd')==str(wd)
                curr=metadata(rows,startleaf,phase='resume',seen=baseline_ids)
                trace['exact_metadata_suffix']=curr==leaf
                if trace['exact_metadata_suffix']:break
                time.sleep(.075)
            chain={};nodes=list(tree['tree'])
            while nodes:
                req(len(chain)<256,'resume-tree-limit');node=nodes.pop();e=node['entry']
                req(isinstance(e.get('id'),str) and e['id'] not in chain,'resume-tree-duplicate');chain[e['id']]=e;nodes.extend(node['children'])
            cursor=leaf;visited=set()
            while cursor is not None:
                req(cursor in chain and cursor not in visited,'resume-tree-ancestry');visited.add(cursor);cursor=chain[cursor]['parentId']
            trace['seed_leaf_ancestor']=oldleaf in visited
            # Physical suffix and active tree suffix must match, not merely end at the same id.
            req(all(chain.get(r['id'])==r for r in rows),'resume-physical-tree-mismatch')
        req(all(trace[x] for x in ('same_id','same_path','same_header','exact_transcript','seed_leaf_ancestor','exact_metadata_suffix')),'auto-resume-positive-control-failed')
    req(plain.clean_exit,'control-abnormal-exit')
    mark('ordinary-autoResume-positive-control-on-real-lure')

def owned(root,env,wd,home):
    # Independent host lifecycle; keep a real answered negative lure in the
    # very same cwd when testing the fresh worker's private session-dir.
    sid,old,oldleaf,_,_=seed_worker(env,wd,home);oldhash=digest(old)
    with admit(root,env,wd) as accepted:
        req(accepted is not None,'cannot-reserve-adapter-slot')
        private,w=accepted
        s,new,alloc=state(w)
        req(new!=sid and alloc.parent==private and s['messageCount']==0 and not s['isStreaming'] and w.rpc('get_messages')['messages']==[],'not-a-blank-fresh-worker')
        mark('retained-child-fresh-unlike-control')
        rid,ref,leaf=journal(w,private,wd,PROMPTS[1]); req(rid==new,'moved-on-prompt')
        lock=lock_witness(w.p,new,home);lease(env,wd,new,True)
        mark('same-live-child-persisted-id-file-branch-and-observable-stock-OFD-sidecar')
        before=digest(ref);before_bytes=safe_journal(ref)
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
    req(w.clean_exit and digest(old)==oldhash,'abnormal-exit-or-existing-transcript-changed')
    exact_exit(before_bytes,safe_journal(ref),leaf)
    mark('stock-lease-released-after-original-child-exit-and-transcript-preserved')

def run_lane(name,fn,srv,seconds):
    trace.clear();Provider.active=None;Provider.sent=[];Provider.rejected=0
    signal.alarm(seconds)
    try:
        with tempfile.TemporaryDirectory(prefix='private-',dir=ROOT) as d:
            root=Path(d);env,wd,home=lane_env(root,srv);fn(root,env,wd,home)
    except Exception as e:
        code=str(e) if isinstance(e,(Gate,TimeoutError)) and re.fullmatch('[a-z0-9-]+',str(e)) else 'fixture-'+type(e).__name__
        print(json.dumps({'lane':name,'status':'BLOCKED','at':code,'redacted':trace}),flush=True);return False
    finally:signal.alarm(0);Provider.active=None
    print(json.dumps({'lane':name,'status':'PASS','redacted':trace}),flush=True);return True

def main():
    req(os.geteuid()!=0 and ROOT.is_dir() and str(BIN)=='/gate/omp' and digest(BIN)==KNOWN,'not-verified-nonroot-fixture')
    req({name for _,name in socket.if_nameindex()}=={'lo'},'not-offline')
    req(Path('/proc/self/status').read_text().split('NoNewPrivs:')[1].split()[0]=='1','privilege-guard')
    os.umask(0o077)
    with http.server.HTTPServer(('127.0.0.1',0),Provider) as srv:
        threading.Thread(target=srv.serve_forever,daemon=True).start()
        gates={}
        for name,fn,seconds in [('blank',blank_lane,65),('control',control,100),('owned',owned,125)]:
            gates[name]=run_lane(name,fn,srv,seconds)
        srv.shutdown();trace.clear();trace['separate_lanes']=gates
        req(all(gates.values()),'one-or-more-stock-gates-not-passed')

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

