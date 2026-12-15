import {useState,useEffect,useRef} from "react";
import {useRpc} from "@get-bb/plugin-sdk/app";
import type {rpcContract} from "./server";
import "./app.css";
type Row={id:string,title:string,project:string,date:string,model:string,i:number,c:number,o:number,last:number,window:number,at:number,
  source:string,kind:string,n:number,u:number,archive:boolean,ref:string,parent:string,context:boolean,method:string};
type Report={rows:Row[],now:number,threads:number,missing:number,errors:number,updates:number,coverage:any};
type Info={biggest:{name:string,size:number,at:number,labels:string[]}[],sources:{name:string,n:number,size:number}[],files:{name:string,n:number}[],clipped:number};
const num=(n:number)=>n.toLocaleString("ru-RU");
const pct=(n:number,d:number)=>d?(100*n/d).toLocaleString("ru-RU",{maximumFractionDigits:1})+"%":"—";
const showDate=(d:string)=>d?d.split("-").reverse().join("."):"Без даты";
const key=(r:Row)=>JSON.stringify([r.id,r.ref,r.model,r.date]);
const types:Record<string,string>={main:"Основные",agent:"Субагенты",review:"Автопроверки"};
const methods:Record<string,string>={record:"Модель из записи расхода",turn:"Модель из контекста запроса",counter:"Прирост счётчика",mixed:"Несколько источников",balance:"Остаток без даты",index:"Только итог",empty:"Без данных",bb:"Счётчик BB"};
const msday=(t:number)=>new Date(t+10800000).toISOString().slice(0,10);
const metric={all:"Всего токенов",fresh:"Новый вход",i:"Весь вход",c:"Из кэша",o:"Выход"};
type Metric=keyof typeof metric;
function tally(a:Row[]){
  let i=0,c=0,o=0,u=0;
  for(const r of a){i+=r.i;c+=r.c;o+=r.o;u+=r.u||0;}
  return {i,c,o,u,fresh:i-c,all:i+o+u};
}
function grouped(rows:Row[],field:"date"|"model",by:Metric){
  const map=new Map<string,Row[]>();
  for(const r of rows){if(r.method==="empty"&&field==="date")continue;const a=map.get(r[field])||[];a.push(r);map.set(r[field],a);}
  return Array.from(map,([name,list])=>({name,value:tally(list)[by]})).sort((a,b)=>field==="date"?b.name.localeCompare(a.name):b.value-a.value);
}
function Bars({rows,field,by,chosen,select}:{rows:Row[],field:"date"|"model",by:Metric,chosen:string,select:(x:string)=>void}){
  const a=grouped(rows,field,by);
  const max=Math.max(1,...a.map(b=>b.value));
  return <section><h3>{field==="model"?"Модели":"Дни · МСК"}<small>{a.length}</small></h3>
    <div className="tb-scroll">{a.map(({name,value})=>{
      const id=name||"undated";
      return <button className="tb-band" key={id} aria-pressed={chosen===id} onClick={()=>select(chosen===id?"":id)}>
        <span><span>{field==="date"?showDate(name):name}</span><b>{num(value)}</b></span>
        <span className="tb-track"><i style={{width:100*value/max+"%",background:field==="date"?"var(--tblue)":"var(--tgreen)"}}/></span>
      </button>})}{!a.length&&<p>Нет показаний</p>}</div>
  </section>;
}
function Context({r}:{r:Row}){
  const rpc=useRpc<typeof rpcContract>();
  const [detail,set]=useState<Info|null>(null),[err,fail]=useState(false);
  useEffect(()=>{
    let live=true;
    const {id,date,model}=r;
    rpc.call("detail",{id,date,model}).then(v=>{if(live)set(v)},()=>{if(live)fail(true)});
    return ()=>{live=false};
  },[rpc,r.id,r.date,r.model,r.at]);
  const max=Math.max(1,...(detail?.sources||[]).map(s=>s.size));
  return <article>
    <h3>Контекст чата</h3>
    <p>{r.date&&r.model!=="Не определено"?"События за выбранный день для указанной модели.":"Доступная история чата в границах известных даты и модели. Она может пересекаться с другими строками."}</p>
    {!!r.last&&<div className="tb-window">Последний запрос с ответом · {num(r.last)}{r.window>0?" из "+num(r.window)+" токенов окна ("+pct(r.last,r.window)+")":""}</div>}
    {!detail&&<p>{err?"Не удалось прочитать историю. Обнови дашборд.":"Собираю источники…"}</p>}
    {detail&&<div className="tb-grid"><div><b>Источники · события / символы</b>
      {detail.sources.map(s=><div key={s.name} className="tb-src"><span>{s.name} × {s.n}</span><b>{s.size?num(s.size):"—"}</b><span className="tb-track"><i style={{width:100*s.size/max+"%"}}/></span></div>)}
      {!detail.sources.length&&<p>Нет доступных событий</p>}</div>
      <div><b>Файлы в командах чтения и просмотра · до 30</b><div className="tb-files">
      {detail.files.map(f=><code key={f.name}>{f.name}{f.n>1?" × "+f.n:""}</code>)}
      {!detail.files.length&&<p>Имена файлов не распознаны</p>}</div>
      <p>Размеры относятся к сохранённым сообщениям и результатам. BB может сокращать вывод. Имена в командах не гарантируют чтение всего файла. Скрытые инструкции и фактический состав кэша провайдер не раскрывает.</p>
      {!!detail.clipped&&<p>Признаки обрезки в {detail.clipped} результатах.</p>}</div></div>}
    {!!detail?.biggest?.length&&<div><b>Самые объёмные события · МСК</b>
      {detail.biggest.map((x,j)=><div className="tb-src" key={j}>
        <span>{new Date(x.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"})} · {x.name}
          {!!x.labels.length&&<small>{x.labels.join(", ")}</small>}</span><b>{num(x.size)} симв.</b>
        </div>)}</div>}
  </article>
}
function Economy(){
  const rpc=useRpc<typeof rpcContract>();
  const [state,set]=useState<{enabled:boolean,active:boolean,source:string}>();
  const [busy,wait]=useState(false),[error,fail]=useState(false);
  useEffect(()=>{
    let live=true;
    rpc.call("economy").then(v=>{if(live)set(v)},()=>{if(live)fail(true)});
    return ()=>{live=false};
  },[rpc]);
  async function toggle(){
    wait(true);fail(false);
    try {
      set(state ? await rpc.call("setEconomy",{enabled:!state.enabled}) : await rpc.call("economy"));
    } catch {fail(true)} finally {wait(false)}
  }
  const external=state?.source==="external",blocked=state?.source==="unreadable";
  return <aside className="tb-economy">
    <div><strong>Экономия контекста</strong>
      <small>{external?"Правила уже в AGENTS.md. Плагин их не дублирует.":
        blocked?"Проверь доступ к AGENTS.md. Добавление правил приостановлено.":
        !state?"Проверяем настройки…":state.active?"В новых чатах агент читает по частям и сокращает длинные логи. Проверки сохраняются.":
        "Плагин только показывает расход. Настройки пользователя сохранены."}</small>
      {error&&<small role="alert">Не удалось обновить настройки. Повтори попытку.</small>}
    </div>
    <button type="button" disabled={busy||(!state&&!error)} aria-pressed={state?.enabled}
      aria-label={state?"Добавлять правила экономии, если их нет в AGENTS.md":"Повторить запрос настроек"}
      onClick={toggle}>{busy?"Сохраняем…":!state?(error?"Повторить":"…"):
      external||blocked?(state.enabled?"Авто":"Выкл."):(state.enabled?"Включена":"Включить")}</button>
  </aside>
}

export function Panel(){
  const rpc=useRpc<typeof rpcContract>();
  const [data,set]=useState<Report|null>(null), [err,fail]=useState(false),[busy,wait]=useState(true);
  const [project,setProject]=useState(""),[date,setDate]=useState(""),[model,setModel]=useState("");
  const [period,range]=useState("0"),[by,sort]=useState<Metric>("all"),[expanded,expand]=useState("");
  const [origin,filterOrigin]=useState(""),[role,filterRole]=useState(""),[status,filterStatus]=useState("");
  const [limit,more]=useState(25),[term,search]=useState("");
  const id=useRef(0);
  function refresh(){
    const n=++id.current;wait(true);fail(false);
    rpc.call("report").then(v=>{if(n===id.current)set(v)},()=>{if(n===id.current)fail(true)}).finally(()=>{if(n===id.current)wait(false)});
  }
  useEffect(()=>{refresh();return()=>{id.current++}},[rpc]);
  const coverage=data?.coverage;
  useEffect(()=>{
    if(!coverage?.running||err||busy)return;
    const timer=setTimeout(refresh,1100);return()=>clearTimeout(timer);
  },[coverage,err,busy]);
  const rows=data?.rows||[];
  const from=period==="0"?"":msday((data?.now||Date.now())-(Number(period)-1)*86400000);
  const base=rows.filter(r=>(!origin||r.source===origin)&&(!project||r.project===project)&&(!from||r.date>=from)&&
    (!status||(status==="archive"?r.archive:status==="live"?!r.archive:r.method===status))&&
    (!term||[r.title,r.model,r.ref,r.parent].join(" ").toLowerCase().includes(term.toLowerCase())));
  const scope=base.filter(r=>!role||r.kind===role);
  const matchesD=(r:Row)=>!date||(r.date||"undated")===date;
  const matchesM=(r:Row)=>!model||r.model===model;
  const selected=scope.filter(r=>matchesD(r)&&matchesM(r)).sort((a,b)=>tally([b])[by]-tally([a])[by]);
  const sum=tally(selected), unassigned=tally(rows.filter(r=>!r.date||r.model==="Не определено"));
  const origins=[...new Set(rows.map(r=>r.source))].sort();
  const projects=[...new Set(rows.map(r=>r.project))].sort();
  function reset(){setProject("");setDate("");setModel("");range("0");search("");expand("");more(25);filterRole("");filterOrigin("");filterStatus("");}
  return <div className="tb-dash"><main>
    <header><div><h2>Расход токенов</h2><p>{data?"Сессий с данными "+num(data.threads-data.missing)+" из "+num(data.threads)+" · обновлено "+new Date(data.now).toLocaleTimeString("ru-RU",{timeZone:"Europe/Moscow"})+" МСК":"Статистика BB и локального Codex"}</p></div>
      <button disabled={busy} onClick={refresh}>{busy?"Загрузка…":"↻ Обновить"}</button></header>
    <Economy/>
    {err&&<p role="alert">Не удалось обновить отчёт. Проверь подключение BB и повтори.</p>}
    {!!data?.errors&&<p role="alert">Не обновились чаты · {data.errors}. Показаны доступные данные.</p>}
    {coverage?.running&&<p role="status">Индексирую журналы Codex · {coverage.done} из {coverage.files}. До завершения показана последняя доступная сводка.</p>}
    {!!coverage&&!coverage.running&&<details className="tb-coverage">
      <summary>Охват · {num(coverage.files)} журналов · BB {coverage.matched}/{coverage.bbThreads} · только итог {coverage.catalogOnly} · без данных {data?.missing}</summary>
      <p>По записи запроса · {num(coverage.exact)}. По модели из контекста · {num(coverage.inferred)}. По старым счётчикам · {num(coverage.legacy)}. Повторных ответов · {coverage.repeats}. Исключено из истории родительских чатов · {num(coverage.inheritedTokens)} токенов.</p>
      <p>Чаты BB с журналом учтены один раз. Субагенты и служебные автопроверки показаны отдельно. Итоги без разбивки входят только в «Всего токенов». Для проверки сессий без показаний выбери «Без данных» за всё время.</p>
    </details>}
    {!!coverage&&(coverage.failed+coverage.invalid+coverage.indexErrors+coverage.partial>0)&&<p role="alert">Проверь охват · ошибок чтения {coverage.failed}, некорректных записей {coverage.invalid}, недоступных индексов {coverage.indexErrors}, неполных сессий {coverage.partial}.</p>}
    <div className="tb-tools">
      <select aria-label="Период" value={period} onChange={e=>{range(e.target.value);setDate("")}}>
        <option value="0">Всё время</option><option value="1">Сегодня</option><option value="7">7 дней</option><option value="30">30 дней</option></select>
      <select aria-label="Проект" value={project} onChange={e=>{setProject(e.target.value);setDate("");setModel("")}}><option value="">Все проекты</option>{projects.map(p=><option key={p}>{p}</option>)}</select>
      <select aria-label="Источник" value={origin} onChange={e=>{filterOrigin(e.target.value);setProject("");setDate("");setModel("")}}><option value="">Все источники</option>{origins.map(p=><option key={p}>{p}</option>)}</select>
      <select aria-label="Статус" value={status} onChange={e=>{filterStatus(e.target.value);setDate("");setModel("");if(["empty","index"].includes(e.target.value))range("0")}}>
        <option value="">Все сессии</option><option value="live">Вне архива</option><option value="archive">В архиве</option><option value="index">Только итог</option><option value="empty">Без данных</option>
      </select>
      <input placeholder="Найти чат" aria-label="Найти чат, модель или ID" value={term} onChange={e=>search(e.target.value)}/>
      <button onClick={reset}>Сбросить</button>
    </div>
    <div className="tb-tools tb-roles">{["","main","agent","review"].map(k=>{
      const subset=base.filter(r=>(!k||r.kind===k)&&matchesD(r)&&matchesM(r));
      return <button key={k} aria-pressed={role===k} onClick={()=>{filterRole(k);more(25)}}>{types[k]||"Все роли"} · {num(tally(subset)[by])}<small>{num(new Set(subset.map(r=>r.id)).size)} сесс.</small></button>
    })}</div>
    <div className="tb-kpis">{(Object.keys(metric) as Metric[]).map(k=><button key={k} aria-pressed={by===k} onClick={()=>sort(k)}>
      <span>{metric[k]}</span><strong>{num(sum[k])}</strong>
      <small>{k==="c"?pct(sum.c,sum.i)+" от входа":k==="fresh"?"Без кэша":k==="i"?"Включая кэш":k==="o"?"Ответ модели":"Все токены"}</small></button>)}</div>
    {unassigned.all>0&&<p className="tb-note">Во всей истории у {num(unassigned.all)} токенов нет точного дня или модели. Фильтр периода исключает записи без даты. В выборке без разбивки на вход и выход · {num(sum.u)}.</p>}
    <div className="tb-grid"><Bars rows={scope.filter(matchesM)} field="date" by={by} chosen={date} select={setDate}/>
      <Bars rows={scope.filter(matchesD)} field="model" by={by} chosen={model} select={setModel}/></div>
    <h3>Сессии · {num(new Set(selected.map(r=>r.id)).size)} <small>{metric[by]} ↓</small></h3>
    <div className="tb-tools">{date&&<button onClick={()=>setDate("")}>{showDate(date==="undated"?"":date)} ×</button>}{model&&<button onClick={()=>setModel("")}>{model} ×</button>}</div>
    <section className="tb-list">
      <div className="tb-row tb-head"><span>Чат и проект</span><span>День и модель</span><span>Новый вход</span><span>Кэш</span><span>Выход</span></div>
      {selected.slice(0,limit).map(r=><div key={key(r)}>
        <button className="tb-row" aria-expanded={expanded===key(r)} onClick={()=>expand(expanded===key(r)?"":key(r))}>
          <span><b title={r.title}>{expanded===key(r)?"▾ ":"▸ "}{r.title}</b><small>{r.project} · {types[r.kind]}{r.archive?" · архив":""}</small><small>{r.method==="empty"?"Без данных":num(tally([r]).all)+" всего"}</small></span>
          <span>{showDate(r.date)}<small>{r.model}</small></span>
          <span>{r.u||r.method==="empty"?"—":num(r.i-r.c)}</span><span>{r.u||r.method==="empty"?"—":num(r.c)}<small>{pct(r.c,r.i)}</small></span><span>{r.u||r.method==="empty"?"—":num(r.o)}</span>
        </button>
        {expanded===key(r)&&<article><b>{r.source} · {methods[r.method]}{r.n?" · записей "+num(r.n):""}</b>
          <p>Сессия {r.ref||r.id}{r.parent?" · родитель "+r.parent:""}{r.archive?" · архив":""}</p>
          {r.context?<Context r={r}/>:<p>{r.method==="empty"?"Нет сохранённых показаний. Это не означает нулевой расход.":"Для сессий вне чатов BB загружаются только сведения о расходе. Тексты и команды не импортируются."}</p>}
        </article>}
      </div>)}
      {!selected.length&&!busy&&<p>Нет данных по этим фильтрам.</p>}
      {selected.length>limit&&<button onClick={()=>more(limit+25)}>Показать ещё</button>}
    </section>
    <p>Нажми на показатель, день или модель для разбивки. Даты указаны по Москве. Данные этого компьютера включают кэш. Счётчики токенов не равны списаниям по подписке.</p>
  </main></div>
}
