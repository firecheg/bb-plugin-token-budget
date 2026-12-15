// Read only local Codex accounting records. Never retain prompts, tool data or credentials.
import {createReadStream} from "node:fs";
import {readdir,lstat} from "node:fs/promises";
import {homedir} from "node:os";
import {join} from "node:path";
import {createHash} from "node:crypto";
import {createZstdDecompress} from "node:zlib";
import {day,unknown} from "./usage";
const home=process.env.CODEX_HOME||join(homedir(),".codex");
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const valid=(s:any)=>typeof s==="string"&&uuid.test(s)?s:"";
const safe=(s:any)=>typeof s==="string"&&/^[\w.:\-+/]{1,100}$/.test(s)?s:"";
type Sample=[number,string,number,number,number,string,number,number];
type FileData={id:string,parent:string,kind:string,source:string,model:string,events:Sample[],errors:number,
  window:number,offset:number,prior:number[],started:number,archive:boolean,first:number[],fork:string};
const sig=(s:string)=>createHash("sha256").update(s).digest("hex").slice(0,32);
function fields(a:any){
  const v=[a?.input_tokens,a?.cached_input_tokens??0,a?.output_tokens];
  return v.every(n=>Number.isSafeInteger(n)&&n>=0)&&v[0]>=v[1]?v:null;
}
export function consume(f:FileData,j:any){
  const p=j.payload||{}, ts=Date.parse(j.timestamp);
  if(!Number.isFinite(ts))return;
  if(j.type==="session_meta"){
    if(f.id)return;
    const sub=p.source?.subagent,spawn=sub?.thread_spawn;
    f.id=valid(p.id)||valid(p.session_id);
    f.parent=valid(p.parent_thread_id)||valid(spawn?.parent_thread_id);
    f.fork=valid(p.forked_from_id);
    f.kind=sub?.other==="guardian"?"review":sub||f.parent||p.agent_path?"agent":"main";
    f.source=String(p.originator||"").toLowerCase()==="bb"?"BB":
      /desktop/i.test(p.originator||"")?"Codex Desktop":/exec|cli/i.test(p.originator||"")?"Codex CLI":"Codex";
    f.started=ts; f.model=safe(p.model);return;
  }
  if(j.type==="turn_context"){f.model=safe(p.model)||f.model;return;}
  if(j.type==="token_usage_record"){
    if(p.thread_id&&f.id&&p.thread_id!==f.id)return;
    const a=fields(p.usage);
    if(!a){f.errors++;return;}
    const model=safe(p.model)||f.model||unknown;
    const total=fields(p.thread_token_usage);
    const key=p.response_id?sig(p.response_id):sig([f.id,p.turn_id,ts,total,a].join(":"));
    f.events.push([ts,model,a[0],a[1],a[2],key,total?total[0]+total[2]:0,p.model?1:2]);
    return;
  }
  if(j.type!=="event_msg"||p.type!=="token_count"||!p.info)return;
  const info=p.info,t=fields(info.total_token_usage);
  if(Number.isSafeInteger(info.model_context_window))f.window=info.model_context_window;
  if(!t)return;
  const previous=f.prior, now=t[0]+t[2];
  if(previous.length&&previous[0]+previous[2]===now)return;
  const a=fields(info.last_token_usage);
  f.prior=t;
  if(!now)return;
  const step=previous.length? t.map((x,i)=>x-previous[i]):t;
  const usable=step.every(x=>x>=0)&&step[0]>=step[1];
  const inc=usable?step:a;
  if(!inc){f.errors++;return;}
  // A fork can start with an inherited counter. Preserve the observed request only.
  const inherited=!previous.length&&a&&a[0]+a[2]<now;
  const v=inherited?a!:inc;
  if(inherited&&!f.fork)f.first=t.map((x,i)=>x-v[i]);
  f.events.push([ts,f.model||unknown,v[0],v[1],v[2],"",now,3]);
}
export function empty(archive=false):FileData{
  return {id:"",parent:"",kind:"main",source:"Codex",model:"",events:[],errors:0,window:0,
    prior:[],offset:0,started:0,archive,first:[],fork:""};
}
const header=/"type"\s*:\s*"(?:session_meta|turn_context|token_usage_record|token_count)"/;
export async function scanFile(path:string,size:number,data:FileData,stop:()=>boolean=()=>false){
  const compressed=path.endsWith(".zst");
  const file=createReadStream(path,{start:compressed?0:data.offset,end:size-1,highWaterMark:512*1024});
  const stream=compressed?file.pipe(createZstdDecompress({chunkSize:256*1024})):file;
  if(compressed)file.on("error",err=>stream.destroy(err));
  let carry:Buffer=Buffer.alloc(0), skip=false,bytes=data.offset,work=0;
  function line(b:Buffer){
    if(!header.test(b.subarray(0,185).toString("utf8")))return;
    try{consume(data,JSON.parse(b.toString("utf8")))}catch{data.errors++}
  }
  try{
    for await(const raw of stream){
      if(stop())throw Error("stopped");
      const b=raw as Buffer;
      let start=0;
      while(start<b.length){
        const end=b.indexOf(10,start);
        if(end<0){
          if(!skip){
            const rest=b.subarray(start);
            if(carry.length+rest.length>8388608){skip=true;carry=Buffer.alloc(0);}
            else {
              carry=carry.length?Buffer.concat([carry,rest]):Buffer.from(rest);
              if(carry.length>=185&&!header.test(carry.subarray(0,185).toString("utf8"))){skip=true;carry=Buffer.alloc(0)}
            }
          }
          break;
        }
        if(!skip)line(carry.length?Buffer.concat([carry,b.subarray(start,end)]):b.subarray(start,end));
        skip=false;carry=Buffer.alloc(0);start=end+1;data.offset=bytes+start;
      }
      bytes+=b.length;work+=b.length;
      if(work>=8388608){work=0;await new Promise<void>(r=>setImmediate(r));}
    }
    if(compressed&&carry.length&&!skip)line(carry);
  }finally{stream.destroy();file.destroy()}
  if(!data.id)throw Error("missing session metadata");
  return data;
}
type Indexed={id:string,model:string,tokens_used:number,parent:string,kind:string,source:string,archived:number};
export function indexRows(){
  const rows=new Map<string,Indexed>();
  let errors=0;
  for(const name of ["state_5.sqlite","sqlite/state_5.sqlite"]){
    let con:any;
    try{
      const path=join(home,name);
      if(!process.getBuiltinModule("fs").existsSync(path))continue;
      const sqlite=process.getBuiltinModule("node:sqlite") as any;
      con=new sqlite.DatabaseSync(path,{readOnly:true,allowExtension:false});
      con.exec("PRAGMA query_only=ON;PRAGMA busy_timeout=1000");
      const cols=new Set(con.prepare("pragma table_info(threads)").all().map((c:any)=>c.name));
      const sql="select id, model, tokens_used, archived, "+(cols.has("originator")?"originator":"null as originator")+
        ", source like '%guardian%' as guardian, source like '%subagent%' as sub from threads";
      const parents=new Map<string,string>(con.prepare("select parent_thread_id,child_thread_id from thread_spawn_edges").all().map((r:any)=>[r.child_thread_id,r.parent_thread_id]));
      for(const row of con.prepare(sql).all()){
        if(!valid(row.id)||rows.has(row.id))continue;
        rows.set(row.id,{id:row.id,parent:valid(parents.get(row.id)),model:safe(row.model),tokens_used:row.tokens_used,
          archived:row.archived,kind:row.guardian||row.model==="codex-auto-review"?"review":row.sub||parents.has(row.id)?"agent":"main",
          source:row.originator==="bb"?"BB":/desktop/i.test(row.originator||"")?"Codex Desktop":/exec|cli/i.test(row.originator||"")?"Codex CLI":"Codex"});
      }
    }catch{errors++}finally{con?.close()}
  }
  return {rows,errors};
}
export function aggregate(all:FileData[],index:Map<string,Indexed>){
  const byId=new Map<string,FileData[]>(), result=new Map<string,any>(),seen=new Set<string>();
  let repeats=0,partial=0,inferred=0,exact=0,legacy=0,inherited=0,inheritedTokens=0;
  const prefixes=new Map<string,Set<string>>();
  function ancestorCounters(id:string){
    if(!id)return;
    if(!prefixes.has(id)){
      const keys=new Set<string>();
      for(const f of byId.get(id)||[])for(const e of f.events)
        if(!e[5])keys.add([e[2],e[3],e[4],e[6]].join(":"));
      prefixes.set(id,keys);
    }
    return prefixes.get(id);
  }
  for(const f of all){const a=byId.get(f.id)||[];a.push(f);byId.set(f.id,a)}
  for(const id of new Set([...byId.keys(),...index.keys()])){
    const parts=byId.get(id)||[], meta=index.get(id), h=parts[0];
    const kind=meta?.kind==="agent"?"agent":h?.kind||meta?.kind||"main";
    const source=h?.source||meta?.source||"Codex",parent=h?.parent||meta?.parent||"";
    const archive=Boolean(meta?.archived||h?.archive);
    const buckets=new Map<string,any>();
    function add(date:string,model:string,i:number,c:number,o:number,method:string,at=0,window=0,u=0){
      const k=date+"|"+model;
      const b=buckets.get(k)||{date,model,i:0,c:0,o:0,u:0,last:0,window:0,at:0,method,n:0};
      if(method!==b.method)b.method="mixed";
      b.i+=i;b.c+=c;b.o+=o;b.u+=u;
      if(at){b.n++;if(at>=b.at){b.last=i+o;b.window=window;b.at=at}}
      buckets.set(k,b);
    }
    const records=parts.flatMap(f=>f.events).sort((a,b)=>a[0]-b[0]);
    const first=records.find(e=>e[5]);
    // Forks can replay the parent's full history with entirely new timestamps.
    // Match only the initial sequence in a known ancestor, including cumulative totals.
    const ancestor=ancestorCounters(h?.fork);
    let prev=0,missing=0,atStart=true,replayed=false;
    for(const [ts,model,i,c,o,key,total,method] of records){
      const m=model===unknown?(meta?.model||unknown):model;
      if(key){
        if(seen.has(key)){repeats++;replayed=true;continue;}
        seen.add(key);
        if(method===1)exact++;else inferred++;
      }else{
        // Counters report the same request as the ledger. Only use older, pre-ledger entries.
        if(first&&ts>=first[0])continue;
        if(total<=prev)continue;
        prev=total;
        if(i+o===0)continue;
        if(atStart&&ancestor?.has([i,c,o,total].join(":"))){
          inherited++;inheritedTokens+=i+o;replayed=true;continue;
        }
        atStart=false;legacy++;
      }
      add(day(ts),m,i,c,o,key?(method===1?"record":"turn"):"counter",ts,h?.window||0);
    }
    // A non-forked log may begin with a saved historical balance before the first request.
    const head=parts.find(f=>f.first.length&&!f.fork&&f.events[0]?.[5]==="");
    if(head&&(!first||head.events[0][0]<first[0])){
      const [i,c,o]=head.first;
      if(i>=c&&c>=0&&o>=0&&i+o>0)add("",kind==="review"?"codex-auto-review":unknown,i,c,o,"balance");
    }
    if(!replayed&&!buckets.size&&meta?.tokens_used&&meta.tokens_used>0){
      add("",meta.model||unknown,0,0,0,"index",0,0,meta.tokens_used);
    }
    if(first&&first[6]>first[2]+first[4]+prev&&!h?.fork)missing=first[6]-first[2]-first[4]-prev;
    if(missing)partial++;
    result.set(id,{id,source,parent,kind,archive,missing,model:h?.model||meta?.model||unknown,rows:[...buckets.values()]});
  }
  return {result,quality:{repeats,partial,exact,inferred,legacy,inherited,inheritedTokens}};
}

export function createLedger(bb:any,db:any){
  db.exec("CREATE TABLE IF NOT EXISTS codex_files_v1 (k TEXT PRIMARY KEY,stamp TEXT NOT NULL,bytes INTEGER NOT NULL,body TEXT NOT NULL) WITHOUT ROWID");
  const save=db.prepare("INSERT OR REPLACE INTO codex_files_v1(k,stamp,bytes,body) VALUES(?,?,?,?)");
  const remove=db.prepare("DELETE FROM codex_files_v1 WHERE k=?");
  let disposed=false, running:Promise<void>|undefined;
  const cache=new Map<string,{stamp:string,bytes:number,data:FileData}>();
  let snapshot=aggregate([],new Map());
  const status={running:false,done:0,files:0,failed:0,invalid:0,indexErrors:0,last:0};
  bb.onDispose?.(()=>{disposed=true});
  async function refresh(){
    Object.assign(status,{running:true,done:0,files:0,failed:0,invalid:0,indexErrors:0});
    const jobs:{path:string,archive:boolean,stamp:string,k:string,bytes:number}[]=[];
    const existing=new Set<string>();
    const root=await lstat(home);
    if(!root.isDirectory()||root.isSymbolicLink())throw Error("unavailable Codex directory");
    async function walk(path:string,archive:boolean,depth:number){
      let entries;
      try{
        const dir=await lstat(path);
        if(dir.isSymbolicLink()||!dir.isDirectory())return;
        entries=await readdir(path,{withFileTypes:true});
      }catch(e:any){if(e.code!=="ENOENT")status.failed++;return;}
      for(const entry of entries){
        if(disposed)return;
        if(entry.isSymbolicLink())continue;
        const full=join(path,entry.name);
        if(entry.isDirectory()&&depth<3&&/^\d{1,4}$/.test(entry.name)){
          await walk(full,archive,depth+1);
        }else if(entry.isFile()&&/^rollout-.+\.jsonl(?:\.zst)?$/i.test(entry.name)){
          try{
            const info=await lstat(full);
            if(!info.isFile()||info.isSymbolicLink())continue;
            const k=sig(full);
            existing.add(k);jobs.push({path:full,k,archive,stamp:info.size+":"+info.mtimeMs+":"+info.ino,bytes:info.size});
          }catch{status.failed++;}
        }
      }
    }
    await walk(join(home,"sessions"),false,0);
    await walk(join(home,"archived_sessions"),true,0);
    if(disposed)return;
    const idx=indexRows();status.indexErrors=idx.errors;
    status.files=jobs.length;
    if(!cache.size){
      for(const row of db.prepare("SELECT * FROM codex_files_v1").all()){
        if(!existing.has(row.k)){if(!status.failed)remove.run(row.k);continue}
        try{cache.set(row.k,{stamp:row.stamp,bytes:row.bytes,data:JSON.parse(row.body)})}catch{}
      }
    }
    for(const k of cache.keys())if(!existing.has(k)){cache.delete(k);if(!status.failed)remove.run(k)}
    const batch:any[]=[];
    const commit=db.transaction((a:any[])=>{for(const r of a)save.run(...r)});
    async function worker(){
      while(jobs.length&&!disposed){
        const {k,path,archive,stamp,bytes}=jobs.pop()!;
        const old=cache.get(k);
        if(old?.stamp===stamp){status.done++;continue}
        try{
          const canAppend=old&&bytes>old.bytes&&!path.endsWith(".zst")&&old.stamp.split(":")[2]===stamp.split(":")[2];
          const data=await scanFile(path,bytes,canAppend?{...old.data,events:old.data.events.slice()}:empty(archive),()=>disposed);
          if(disposed)return;
          cache.set(k,{stamp,bytes,data});
          batch.push([k,stamp,bytes,JSON.stringify(data)]);
          if(batch.length>=70)commit(batch.splice(0));
        }catch{status.failed++}
        status.done++;
      }
    }
    jobs.sort((a,b)=>a.bytes-b.bytes);
    await Promise.all([worker(),worker()]);
    if(disposed)return;
    if(batch.length)commit(batch);
    const files=[...cache.values()].map(v=>v.data);
    status.invalid=files.reduce((sum,d)=>sum+d.errors,0);
    snapshot=aggregate(files,idx.rows);
    status.last=Date.now();
  }
  async function get(){
    if(!running&&Date.now()-status.last>4000){
      running=refresh().catch(()=>{status.failed++;status.last=Date.now()}).finally(()=>{running=undefined;status.running=false});
    }
    if(running)await Promise.race([running,new Promise(r=>setTimeout(r,1800))]);
    return {...snapshot,status:{...status}};
  }
  return {get};
}
