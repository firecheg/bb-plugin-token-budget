import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { registerEconomy } from "./economy";
import {dashboard} from "./dashboard";

const economyState = z.object({
  enabled:z.boolean(), active:z.boolean(), source:z.string()
});
const counts = z.object({
  inputTokens: z.number().int().nonnegative(),
  cachedInputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative()
});
const sample = z.object({ last: counts, total: counts });
export const rpcContract = defineRpcContract({
  economy: {input:z.null(),output:economyState},
  setEconomy: {input:z.object({enabled:z.boolean()}).strict(),output:economyState},
  report: {input:z.null(),output:z.object({
    now:z.number(),threads:z.number(),missing:z.number(),errors:z.number(),updates:z.number(),
    coverage:z.record(z.string(),z.union([z.number(),z.boolean()])),
    rows:z.array(z.object({id:z.string(),date:z.string(),model:z.string(),title:z.string(),project:z.string(),
      kind:z.string(),source:z.string(),method:z.string(),context:z.boolean(),archive:z.boolean(),ref:z.string(),parent:z.string(),n:z.number(),u:z.number(),
      i:z.number(),c:z.number(),o:z.number(),last:z.number(),window:z.number(),at:z.number()}))
  })},
  detail: {input:z.object({id:z.string().max(256),date:z.string().max(10),model:z.string().max(100)}),
    output:z.object({biggest:z.array(z.object({name:z.string(),size:z.number(),at:z.number(),labels:z.array(z.string())})),
      sources:z.array(z.object({name:z.string(),size:z.number(),n:z.number()})),
      files:z.array(z.object({name:z.string(),n:z.number()})),clipped:z.number()})},
  usage: {
    input: z.object({ threadId: z.string().min(1).max(256) }).strict(),
    output: sample.nullable()
  }
});

export default function plugin(bb: BbPluginApi) {
  async function usage({ threadId }: {threadId:string}) {
    const [row] = await bb.sdk.threads.events.list({
      threadId, types: ["thread/tokenUsage/updated"], order: "desc", limit: 1
    });
    if (row?.type !== "thread/tokenUsage/updated") return null;
    const result = sample.safeParse(row.data.tokenUsage);
    if (!result.success) return null;
    return result.data;
  }
  const stats=dashboard(bb);
  const economy=registerEconomy(bb);
  bb.rpc.register(rpcContract, {
    usage,...stats,
    economy: async () => economy.status(),
    setEconomy: async ({enabled}) => economy.set(enabled)
  });
  bb.cli.register({
    name: "token-budget",
    summary: "Последний отчёт провайдера о токенах",
    commands: [{name:"show", summary:"Счётчики токенов", usage:"bb token-budget show [thread-id]"},
      {name:"summary",summary:"Итоги дашборда",usage:"bb token-budget summary"},
      {name:"economy",summary:"Экономия контекста",usage:"bb token-budget economy [status|on|off]"}],
    async run(argv, ctx) {
      if(argv[0]==="economy"){
        const mode=argv[1]??"status";
        if(argv.length>2||!["status","on","off"].includes(mode))
          return {exitCode:1,stderr:"bb token-budget economy [status|on|off]\n"};
        const result=mode==="status"?economy.status():economy.set(mode==="on");
        return {exitCode:0,stdout:JSON.stringify(result)+"\n"};
      }
      if(argv[0]==="summary"){
        const {rows,...meta}=await stats.report();
        const total=rows.reduce((a,r)=>({input:a.input+r.i,cache:a.cache+r.c,output:a.output+r.o}),{input:0,cache:0,output:0});
        return {exitCode:0,stdout:JSON.stringify({...meta,...total,rows:rows.length,undated:rows.filter(r=>!r.date).length,
          indexOnlyTokens:rows.reduce((s,r)=>s+r.u,0)})+"\n"};
      }
      const threadId = argv[1] || ctx.threadId;
      if (!threadId || argv[0] !== "show" || argv.length > 2)
        return {exitCode: 1, stderr: "bb token-budget show [thread-id]\n"};
      const data = await usage({threadId});
      return {exitCode:0, stdout: JSON.stringify(data) + "\n"};
    }
  });
}
