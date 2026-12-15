import { useState, useEffect } from "react";
import { definePluginApp, useRpc } from "@get-bb/plugin-sdk/app";
import type { rpcContract } from "./server";
import {Panel} from "./panel";

type Props = {threadId:string};
type Counts = {inputTokens:number, cachedInputTokens:number, outputTokens:number};
const fmt = new Intl.NumberFormat("ru-RU");
function describe(c:Counts) {
  const cached = Math.min(c.inputTokens, c.cachedInputTokens);
  const rate = c.inputTokens ? Math.round(1000 * cached / c.inputTokens) / 10 + "%" : "—";
  return {fresh:fmt.format(c.inputTokens - cached), rate, output:fmt.format(c.outputTokens)};
}

function Meter({threadId}:Props) {
  const rpc = useRpc<typeof rpcContract>();
  const [reading, set] = useState<{id:string,last:Counts,total:Counts}|null>(null);
  const [expanded, toggle] = useState(false);
  useEffect(() => {
    let active = true, busy = false;
    set(null);
    toggle(false);
    async function update() {
      if (busy || document.hidden) return;
      busy = true;
      try {
        const data = await rpc.call("usage", {threadId});
        if (active) set(data && {id:threadId,...data});
      } catch {
        if (active) set(null);
      } finally {busy = false;}
    }
    void update();
    const timer = window.setInterval(update, 30000);
    document.addEventListener("visibilitychange",update);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",update);
    };
  }, [threadId, rpc]);
  if (!reading || reading.id !== threadId) return null;
  const l = describe(reading.last), t = describe(reading.total);
  const text = expanded ? t : l;
  return <button type="button" aria-pressed={expanded}
      style={{fontSize:12, lineHeight:1.45, cursor:"pointer", textAlign:"left", color:"inherit", fontVariantNumeric:"tabular-nums"}}
      title={"Последний отчёт провайдера. Новые входные токены, доля кэша и выходные токены. Нажми для переключения между запросом и сессией. Это не стоимость."}
      onClick={() => toggle(!expanded)}>
    {expanded ? "Сессия" : "Запрос"} · {text.fresh} новых · кэш {text.rate} · выход {text.output}
  </button>;
}
export default definePluginApp(app => {
  app.slots.navPanel({id:"dashboard",title:"Расход токенов",icon:"ChartColumn",path:"dashboard",component:Panel});
  app.slots.experimental_threadContextItem({
    id:"tokens", title:"Расход токенов", group:"usage", order:10,
    banner:{summary:Meter}, card:{row:Meter}
  });
});
