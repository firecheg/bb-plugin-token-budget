// All dates are Moscow time. Never split a historical balance proportionally.
export const day = (t:number) => new Date(t+10800000).toISOString().slice(0,10);
export const unknown = "Не определено";
export const relevant = ["client/turn/requested","turn/input/accepted","thread/tokenUsage/updated"] as const;
export type Point = {s:number,ts:number,kind:string,turn:string,key:string,model:string,
  session:string,i:number,c:number,o:number,li:number,lc:number,lo:number,window:number};
export function point(e:any): Point|undefined {
  const d=e.data, u=d.tokenUsage;
  const base={s:e.seq,ts:e.createdAt,turn:e.scope?.turnId||"",key:"",model:"",session:"",
    i:0,c:0,o:0,li:0,lc:0,lo:0,window:0};
  if(e.type===relevant[0]){
    const model=d.execution?.model ?? d.request?.params?.model;
    return {...base,kind:"request",key:d.requestId||"",model:typeof model==="string"?model.slice(0,100):""};
  }
  if(e.type===relevant[1])return {...base,kind:"accept",key:d.clientRequestId||""};
  if(e.type!==relevant[2]||!u?.total||!u.last)return;
  const val=(a:any)=>[a.inputTokens,a.cachedInputTokens,a.outputTokens];
  const [i,c,o]=val(u.total),[li,lc,lo]=val(u.last);
  if(![i,c,o,li,lc,lo].every(n=>Number.isSafeInteger(n)&&n>=0)||c>i||lc>li)return;
  return {...base,kind:"usage",session:d.providerThreadId||"",i,c,o,li,lc,lo,window:u.modelContextWindow||0};
}
export function lookup(points:Point[]){
  const byRequest=new Map<string,string>(), byTurn=new Map<string,string>();
  for(const p of points){
    if(p.kind==="request"&&p.key)byRequest.set(p.key,p.model);
    if(p.kind==="accept"&&p.turn&&byRequest.get(p.key)&&!byTurn.has(p.turn))
      byTurn.set(p.turn,byRequest.get(p.key)!);
  }
  return byTurn;
}
export function breakdown(points:Point[]){
  const byTurn=lookup(points);
  const buckets=new Map<string,any>(), prev=new Map<string,Point>();
  let model="",pending=new Set<string>(),dates=new Set<string>(),updates=0;
  function add(date:string,m:string,i:number,c:number,o:number,p?:Point) {
    if(!i&&!o)return;
    const k=JSON.stringify([date,m]);
    const b=buckets.get(k)||{date,model:m,i:0,c:0,o:0,last:0,window:0,at:0};
    b.i+=i;b.c+=c;b.o+=o;
    if(p){b.last=p.li+p.lo;b.window=p.window;b.at=p.ts;}
    buckets.set(k,b);
  }
  for(const p of points){
    if(p.kind==="request"){model=p.model||unknown;pending.add(model);dates.add(day(p.ts));continue;}
    if(p.kind!=="usage")continue;
    const a=prev.get(p.session);
    const m=byTurn.get(p.turn)||model||unknown, d=day(p.ts);
    // A counter can reset after a provider restart. Never bill a repeated snapshot twice.
    if(a&&a.i===p.i&&a.c===p.c&&a.o===p.o)continue;
    const base=a&&p.i>=a.i&&p.c>=a.c&&p.o>=a.o&&p.i-p.c>=a.i-a.c?a:null;
    const i=p.i-(base?.i||0),c=p.c-(base?.c||0),o=p.o-(base?.o||0);
    pending.add(m);dates.add(d);
    if(base&&base.turn===p.turn) dates.add(day(base.ts));
    const multiD=dates.size>1,multiM=pending.size>1;
    if(multiD||multiM){
      const ok=p.li<=i&&p.lc<=c&&p.lo<=o&&p.li-p.lc<=i-c;
      const li=ok?p.li:0,lc=ok?p.lc:0,lo=ok?p.lo:0;
      add(multiD?"":d,multiM?unknown:m,i-li,c-lc,o-lo);
      if(ok)add(d,m,li,lc,lo,p);
    }else add(d,m,i,c,o,p);
    prev.set(p.session,p);updates++;dates.clear();pending.clear();
  }
  return {rows:[...buckets.values()],updates};
}
const len=(x:unknown)=>typeof x==="string"?x.length:0;
export function inspect(points:Point[],date:string,model:string){
  const turnMap=lookup(points),sources=new Map<string,{name:string,n:number,size:number}>();
  const files=new Map<string,number>();
  const biggest:{name:string,size:number,at:number,labels:string[]}[]=[];
  let time=0;
  let current="",clipped=0;
  const put=(name:string,size:number,labels:string[]=[])=>{
    const a=sources.get(name)||{name,n:0,size:0};a.n++;a.size+=size;sources.set(name,a);
    if(size>0){
      biggest.push({name,size,at:time,labels});
      biggest.sort((a,b)=>b.size-a.size);if(biggest.length>5)biggest.pop();
    }
  };
  function file(path:string) {
    const n=path.split(/[\\/]/).pop()||"";
    if(!n||n.length>95||/^(?:\.env|id_rsa)|secret|password|credential|token[._-]|\.pem$|\.key$/i.test(n))return;
    if(!/^[\p{L}\d_.() -]+$/u.test(n))return;
    files.set(n,(files.get(n)||0)+1);
    return n;
  }
  function visit(e:any){
    const d=e.data,item=d.item;
    time=e.createdAt;
    if(e.type===relevant[0])current=point(e)?.model||unknown;
    if(date&&date!==day(e.createdAt))return;
    if(model!==unknown && model!==(turnMap.get(e.scope?.turnId)||current||unknown))return;
    if(e.type===relevant[0]){
      for(const x of d.input||[]) {
        if(x.type==="text")put("Сообщения и инструкции",len(x.text));
        else if(/image/i.test(x.type))put("Изображения",0);
        else if(x.type==="skill"){put("Навыки",0);file(x.path||"");}
        else put("Вложения",0);
      }
    }
    if(!item||e.type!=="item/completed")return;
    if(item.type==="commandExecution"){
      const cmd=String(item.command||"");
      const read=/(?:get-content|select-string|\bcat\b|\bhead\b|\btail\b|\bsed\b|\brg\b|\bgrep\b|read_text|readfile)/i.test(cmd);
      const kind=read?"Чтение и поиск":/\bgit\b/i.test(cmd)?"Git":/pytest|vitest|\btest\b|\bbuild\b/i.test(cmd)?"Тесты и сборки":"Остальные команды";
      const labels:string[]=[];
      if(/truncat|обрезано/i.test(String(item.aggregatedOutput||"").slice(0,200)))clipped++;
      if(read&&item.exitCode===0){
        const hits=cmd.match(/[\p{L}\d_.-]+\.(?:md|tsx?|jsx?|mjs|py|java|kt|go|rs|sh|ps1|yml|yaml|toml|json|xml|sql|css|html|vue|log|txt|cs|php|rb|c|cpp|h)\b/giu)||[];
        for(const h of new Set(hits.slice(0,40))){
          const label=file(h);if(label&&labels.length<3)labels.push(label);
        }
      }
      put(labels.some(h=>/^(?:AGENTS|SKILL|CLAUDE)\.md$/i.test(h))?"Инструкции и навыки":kind,len(item.aggregatedOutput),labels);
    }else if(item.type==="toolCall"){
      put("Инструменты и MCP",len(typeof item.result==="string"?item.result:JSON.stringify(item.result??"")));
    }else if(item.type==="imageView"){put("Изображения",0);file(String(item.path||""));}
    else if(item.type==="webFetch"||item.type==="webSearch")put("Веб",0);
    else if(item.type==="delegation")put("Делегирование",0);
  }
  return {visit,result:()=>({biggest,sources:[...sources.values()].sort((a,b)=>b.size-a.size),
    files:[...files.entries()].sort((a,b)=>b[1]-a[1]).slice(0,30).map(([name,n])=>({name,n})),clipped})};
}
