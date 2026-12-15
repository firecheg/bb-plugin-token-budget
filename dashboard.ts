import type { BbPluginApi } from "@get-bb/plugin-sdk";
import {breakdown,inspect,point,relevant, type Point} from "./usage";
import {createLedger} from "./ledger";

export function dashboard(bb:BbPluginApi){
  const db=bb.storage.database();
  const ledger=createLedger(bb,db);
  db.exec("CREATE TABLE IF NOT EXISTS samples(t TEXT NOT NULL, seq INTEGER NOT NULL, point TEXT NOT NULL, PRIMARY KEY(t,seq)) WITHOUT ROWID");
  const latest=db.prepare("SELECT MAX(seq) AS seq FROM samples WHERE t=?");
  const insert=db.prepare("INSERT OR IGNORE INTO samples VALUES(?,?,?)");
  const read=db.prepare("SELECT point FROM samples WHERE t=? ORDER BY seq");
  const del=db.prepare("DELETE FROM samples WHERE t=?");
  const points=(id:string)=>read.all(id).map((v:any)=>JSON.parse(v.point) as Point);
  const pending=new Map<string,Promise<void>>();
  const allowed=new Set<string>();
  const removed=new Set<string>();
  async function collect(threadId:string){
    let after=(latest.get(threadId) as any)?.seq||0;
    for(;;){
      const page=await bb.sdk.threads.events.list({threadId,types:relevant,order:"asc",afterSeq:after,limit:100});
      if(!page.length||removed.has(threadId))break;
      for(const row of page){
        const p=point(row);
        if(p)insert.run(threadId,p.s,JSON.stringify(p));
      }
      const last=page[page.length-1].seq;
      if(last<=after||page.length<100)break;
      after=last;
    }
  }
  function sync(id:string){
    const old=pending.get(id);if(old)return old;
    const run=collect(id).finally(()=>pending.delete(id));pending.set(id,run);return run;
  }
  const touched=new Map<string,number>();
  bb.events.on("experimental_thread.events",({thread})=>{
    if(Date.now()-(touched.get(thread.id)||0)<3500)return;
    touched.set(thread.id,Date.now());
    void sync(thread.id).catch(()=>touched.delete(thread.id));
  });
  const flush=async({thread}:{thread:{id:string}})=>{
    if(pending.has(thread.id))await pending.get(thread.id)?.catch(()=>{});
    await sync(thread.id).catch(()=>touched.delete(thread.id));
  };
  bb.events.on("thread.idle",flush);
  bb.events.on("thread.failed",flush);
  bb.events.on("thread.deleted",({thread})=>{
    removed.add(thread.id);touched.delete(thread.id);allowed.delete(thread.id);del.run(thread.id);
  });
  async function report(){
    const threads=new Map<string,any>(), projects=new Map<string,string>();
    try{for(const p of await bb.sdk.projects.list())projects.set(p.id,p.name)}catch{}
    for(const archived of [false,true]){
      for(let offset=0;;offset+=100){
        const page=await bb.sdk.threads.list({archived,includeHidden:true,limit:100,offset});
        for(const t of page)if(!t.deletedAt)threads.set(t.id,t);
        if(page.length<100)break;
      }
    }
    const scan=ledger.get();
    const rows:any[]=[];let missing=0,errors=0,updates=0;
    const links=new Map<string,any>(),bbOnly=new Map<string,Point[]>();
    allowed.clear();
    const queue=[...threads.values()];
    async function worker(){
      while(queue.length){
        const t=queue.shift();
        allowed.add(t.id);
        try{await sync(t.id)}catch{errors++}
        const events=points(t.id);
        for(const e of events)if(e.session&&t.providerId==="codex")links.set(e.session,t);
        bbOnly.set(t.id,events);
      }
    }
    await Promise.all([worker(),worker(),worker()]);
    const {result,status,quality}=await scan;
    const matched=new Set<string>();
    let catalogOnly=0,covered=0,bbDates=0;
    for(const s of result.values()){
      const link=links.get(s.id);
      if(link&&!s.rows.some((r:any)=>r.i||r.o))continue;
      if(link)matched.add(link.id);
      let up=s.parent,depth=0;
      while(up&&!links.has(up)&&result.get(up)?.parent&&depth++<16)up=result.get(up).parent;
      const owner=link||links.get(up);
      const title=String(owner?.title||owner?.titleFallback||owner?.id||s.source).slice(0,100);
      const project=owner?(projects.get(owner.projectId)||owner.projectId||"Без проекта"):s.source;
      const role=s.kind==="review"?"Автопроверка":s.kind==="agent"?"Субагент":"Сессия";
      if(!s.rows.length)missing++;
      else if(s.rows.some((r:any)=>r.u))catalogOnly++;
      else covered++;
      const items=s.rows.length?s.rows:[{date:"",model:s.model,i:0,c:0,o:0,u:0,n:0,method:"empty",at:0,last:0,window:0}];
      for(const row of items){
        updates+=row.n;
        if(link&&row.date)bbDates++;
        rows.push({...row,id:link?.id||"local-"+s.id,source:owner?"BB":s.source,kind:s.kind,archive:s.archive,
          project,title:link?title:role+" · "+title+" · "+s.id.slice(-8),context:!!link,
          parent:s.parent?s.parent.slice(-8):"",ref:s.id.slice(-8)});
      }
    }
    for(const [id,events] of bbOnly){
      const t=threads.get(id);
      const rest=events.filter(e=>e.kind!=="usage"||!links.has(e.session)||!result.get(e.session)?.rows.some((r:any)=>r.i||r.o));
      const agg=breakdown(rest);
      if(!agg.rows.length&&matched.has(id))continue;
      if(!agg.rows.length)missing++;
      updates+=agg.updates;
      const items=agg.rows.length?agg.rows:[{date:"",model:"Без данных",i:0,c:0,o:0,last:0,window:0,at:0}];
      for(const row of items)rows.push({...row,id,source:"BB",kind:t.parentThreadId?"agent":"main",archive:!!t.archivedAt,
        method:agg.rows.length?"bb":"empty",context:true,u:0,n:0,parent:"",ref:"",
        project:projects.get(t.projectId)||t.projectId||"Без проекта",title:String(t.title||t.titleFallback||id).slice(0,115)});
    }
    rows.sort((a,b)=>b.at-a.at||a.id.localeCompare(b.id));
    return {rows,threads:new Set(rows.map(r=>r.id)).size,missing,errors,updates,now:Date.now(),
      coverage:{...status,...quality,catalogOnly,covered,bbThreads:threads.size,matched:matched.size,bbDates}};
  }
  let loading:ReturnType<typeof report>|undefined;
  async function detail({id,date,model}:{id:string,date:string,model:string}){
    if(!allowed.has(id))throw new Error("Сначала обнови дашборд.");
    const view=inspect(points(id),date,model);
    let after=0;
    for(;;){
      const page=await bb.sdk.threads.events.list({threadId:id,types:["client/turn/requested","item/completed"],afterSeq:after,order:"asc",limit:30});
      for(const row of page)view.visit(row);
      if(page.length<30||page[page.length-1].seq<=after)break;
      after=page[page.length-1].seq;
    }
    return view.result();
  }
  return {report:()=>loading??(loading=report().finally(()=>{loading=undefined})),detail};
}
