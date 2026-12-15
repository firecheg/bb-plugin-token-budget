import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerHooks } from "node:module";
import { registerEconomy, instructions } from "../economy.ts";
import { breakdown, point, day, unknown } from "../usage.ts";

// Mirror the plugin bundler's extension resolution for Node's TypeScript loader.
const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier === "./usage" && context.parentURL?.endsWith("/ledger.ts")
      ? "./usage.ts" : specifier, context);
  }
});
const { aggregate, consume, empty } = await import("../ledger.ts");
hooks.deregister();

test("economy is persistent, opt-out works, and existing AGENTS rules win", () => {
  const dir = mkdtempSync(join(tmpdir(), "budget-"));
  const old = process.env.BB_DATA_DIR;
  const db = new DatabaseSync(":memory:");
  process.env.BB_DATA_DIR = dir;
  try {
    let get;
    const bb = { storage:{ database:()=>db }, agents:{ contributeInstructions:f=>{get=f} } };
    const mode = registerEconomy(bb);
    assert.equal(get(), instructions);
    assert.ok(instructions.length > 200 && instructions.length < 1200);
    mode.set(false);
    assert.equal(get(), null);
    const reopened = registerEconomy(bb);
    assert.equal(reopened.status().enabled, false);
    reopened.set(true);
    writeFileSync(join(dir,"AGENTS.md"),"<!-- bb-token-budget-v1 -->\nmanual\n<!-- /bb-token-budget-v1 -->");
    assert.equal(reopened.status().source, "external");
    assert.equal(get(), null);
    writeFileSync(join(dir,"AGENTS.md"),"<!-- bb-token-budget-v1 -->");
    assert.equal(get(), instructions);
  } finally {
    db.close();
    if (old === undefined) delete process.env.BB_DATA_DIR;
    else process.env.BB_DATA_DIR = old;
    rmSync(dir, {recursive:true,force:true});
  }
});

const ts=Date.parse("2026-03-02T21:00:00Z");
test("days use Moscow midnight", () => {
  assert.equal(day(ts-1),"2026-03-02");
  assert.equal(day(ts),"2026-03-03");
});

test("BB snapshots do not double count cache or retries", () => {
  const tokens={inputTokens:12000,cachedInputTokens:9000,outputTokens:800};
  const event={seq:1,createdAt:ts,type:"thread/tokenUsage/updated",data:{
    providerThreadId:"demo",tokenUsage:{last:tokens,total:tokens}
  }};
  const sample=point(event);
  const {rows,updates}=breakdown([sample,sample]);
  assert.equal(updates,1);
  assert.equal(rows[0].model,unknown);
  assert.equal(rows[0].i+rows[0].o,12800);
  assert.equal(rows[0].i-rows[0].c,3000);
  assert.equal(point({...event,data:{tokenUsage:{last:tokens,total:{...tokens,inputTokens:0}}}}),undefined);
});

const root="00000000-0000-4000-8000-000000000001";
const child="00000000-0000-4000-8000-000000000002";
const record=(f,type,payload)=>consume(f,{timestamp:new Date(ts).toISOString(),type,payload});
test("Astra, subagents, archive and duplicate response IDs", () => {
  const a=empty(), b=empty(true);
  record(a,"session_meta",{id:root});
  record(b,"session_meta",{id:child,source:{subagent:{thread_spawn:{parent_thread_id:root}}}});
  const usage={input_tokens:50,cached_input_tokens:20,output_tokens:10};
  record(a,"token_usage_record",{model:"gpt-6.3-astra-wm",response_id:"r1",usage});
  record(b,"turn_context",{model:"sol"});
  record(b,"token_usage_record",{response_id:"r2",usage});
  record(b,"token_usage_record",{response_id:"r2",usage});
  const {result,quality}=aggregate([a,b],new Map());
  assert.equal(result.get(root).rows[0].model,"gpt-6.3-astra-wm");
  assert.equal(result.get(child).kind,"agent");
  assert.equal(result.get(child).archive,true);
  assert.equal(result.get(child).parent,root);
  assert.equal(result.get(child).rows[0].model,"sol");
  assert.equal(result.get(child).rows[0].i,50);
  assert.equal(quality.repeats,1);
});

test("review and index totals stay separate from dated input", () => {
  const f=empty();
  record(f,"session_meta",{id:root,source:{subagent:{other:"guardian"}}});
  const {result}=aggregate([f],new Map([[root,{id:root,tokens_used:750}]]));
  const review=result.get(root);
  assert.equal(review.kind,"review");
  assert.equal(review.rows[0].date,"");
  assert.equal(review.rows[0].u,750);
  assert.equal(review.rows[0].i,0);
});
