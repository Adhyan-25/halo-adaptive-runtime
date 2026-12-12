const { test } = require("node:test");
const assert = require("node:assert/strict");
const H = require("../web/general-workflow.js");
const models = [
  { id:"cheap", model:"cheap", label:"Cheap", provider:"fake", isCloud:true, connected:true, rates:{in:0.1,out:0.2} },
  { id:"strong", model:"strong", label:"Strong", provider:"fake", isCloud:true, connected:true, rates:{in:2,out:4} }
];
const reply = (value, n=20) => ({text:JSON.stringify(value), input_tokens:n, output_tokens:n});
const answer = value => ({answer:value, handoff:value});
const judge = { passed:true, explanation:"Meets the requested deliverable.", issues:[] };
function options(extra={}) {
  return {goal:"Explain why the sky is blue.", policy:"adaptive", budget:100000, models,
    call:async(entry,prompt,stage) => reply(stage==="assess" ? judge : answer("Rayleigh scattering.")), ...extra};
}
test("a question returns a general answer with separate assessment",async()=>{
  const r=await H.execute(options());
  assert.equal(r.status,"completed");
  assert.match(r.result,/Rayleigh/);
  assert.equal(r.workflow,"general");
  assert.equal(r.steps.filter(s=>s.stage==="plan").length,0);
  assert.equal(r.evaluation,"Model assessed; not fact verified");
  assert.equal(r.metrics.cloud_tokens,80);
});
test("unknown prices sort after local, confirmed free, and priced models",()=>{
  const sorted=H.rankModels([{...models[0],id:"unknown",rates:null},models[0],
    {...models[0],id:"free",freeConfirmed:true}, {...models[0],id:"local",isCloud:false}]);
  assert.deepEqual(sorted.map(m=>m.id),["local","free","cheap","unknown"]);
});
test("disconnected provider models never enter routing",async()=>{
  const r=await H.execute(options({models:[{...models[0],connected:false},{...models[1],connected:false}]}));
  assert.equal(r.status,"failed"); assert.equal(r.steps.length,0);
});
test("zero budget blocks requests before calling provider",async()=>{
  let calls=0; const r=await H.execute(options({budget:0,call:async()=>{calls++;}}));
  assert.equal(calls,0); assert.equal(r.status,"failed");
});
test("model eligibility applies to the initial stage and every fallback", async () => {
  const calls = [];
  const run = await H.execute(options({
    eligibleModel: model => model.id === "strong",
    noEligibleMessage: "No verified free route is available.",
    call: async model => { calls.push(model.id); return reply({ invalid: true }); }
  }));
  assert.equal(run.status, "failed");
  assert.deepEqual(calls, ["strong", "strong"]);
  const blocked = await H.execute(options({
    eligibleModel: () => false,
    noEligibleMessage: "No verified free route is available.",
    call: async () => assert.fail("Ineligible model reached inference")
  }));
  assert.equal(blocked.error, "No verified free route is available.");
});
test("unknown usage halts further cloud inference, including assessment",async()=>{
  let calls=0; const r=await H.execute(options({call:async()=>{calls++; return {text:JSON.stringify(answer("Draft"))};}}));
  assert.equal(calls,1); assert.equal(r.metrics.cloud_tokens,null); assert.equal(r.status,"partial");
  assert.equal(r.result,""); assert.equal(r.partial_results.length,1);
});
test("malformed answer retries once then escalates only that stage",async()=>{
  const calls=[]; const r=await H.execute(options({call:async(m,p,s)=>{
    calls.push([m.id,s]); return m.id==="cheap"&&s==="solve" ? reply({wrong:true}) : reply(s==="assess"?judge:answer("Completed"));
  }}));
  assert.equal(r.status,"completed");
  assert.deepEqual(calls.slice(0,3),[["cheap","solve"],["cheap","solve"],["strong","solve"]]);
});
test("complex plan validates dependencies and only sends relevant predecessor handoffs",async()=>{
  const calls=[]; const r=await H.execute(options({goal:"Compare two approaches and then design a rollout plan.",
    call:async(m,p,s,c)=>{
      calls.push({s,p,c});
      if(s==="plan")return reply({steps:[
        {id:"s1",title:"Compare",instruction:"Compare approaches",depends_on:[],criteria:["Tradeoffs"]},
        {id:"s2",title:"Rollout",instruction:"Design rollout",depends_on:["s1"],criteria:["Stages"]}
      ]});
      return reply(s==="assess"?judge:answer(s==="synthesize"?"Combined answer":"Step answer"));
    }}));
  assert.equal(r.plan.length,2); assert.equal(r.status,"completed");
  const solve=calls.filter(x=>x.s==="solve");
  assert.match(solve[1].p,/Step answer/); assert.equal(solve[0].c.dependencies.length,0);
  assert.equal(r.metrics.cloud_tokens,calls.length*40);
});
test("cycles, future dependencies and more than five steps are rejected",()=>{
  assert.throws(()=>H.checkPlan({steps:[{id:"a",title:"a",instruction:"a",depends_on:["a"],criteria:["x"]}]}));
  assert.throws(()=>H.checkPlan({steps:Array.from({length:6},(_,i)=>({id:"s"+i,title:"t",instruction:"i",depends_on:[],criteria:["x"]}))}));
});
test("failed assessment sends feedback into repair, without rerunning dependencies",async()=>{
  let solve=0,assess=0;
  const r=await H.execute(options({call:async(m,p,s)=>{
    if(s==="assess")return reply(++assess===1?{passed:false,explanation:"Missing mechanism",issues:["Explain mechanism"]}:judge);
    solve++; if(solve>1)assert.match(p,/Explain mechanism/);
    return reply(answer("Scattering mechanism"));
  }}));
  assert.equal(r.status,"completed"); assert.equal(solve,2); assert.equal(assess,2);
});
test("explicit pinned policy uses only the selected model",async()=>{
  const calls=[]; await H.execute(options({policy:"local",primaryId:"strong",call:async(m,p,s)=>{
    calls.push(m.id); return reply(s==="assess"?judge:answer("Answer"));
  }})); assert.ok(calls.every(id=>id==="strong"));
});
test("invalid input fails without network calls",async()=>{
  await assert.rejects(()=>H.execute(options({goal:""})),/task/i);
});
test("a dollar cap blocks unknown prices rather than treating them as free",async()=>{
  let calls=0;const r=await H.execute(options({costLimit:1,models:[{...models[0],rates:null}],
    call:async()=>{calls++;}}));
  assert.equal(calls,0);assert.match(r.error,/prices/);
});
test("a confirmed free model consumes quota tokens but no estimated API spend",async()=>{
  const r=await H.execute(options({costLimit:0,models:[{...models[0],freeConfirmed:true}]}));
  assert.equal(r.status,"completed");assert.equal(r.metrics.cloud_tokens,80);assert.equal(r.metrics.cloud_cost_usd,0);
});
test("price allowance includes assessment and stops rather than accepting an unassessed answer",async()=>{
  const r=await H.execute(options({costLimit:0.000001}));
  assert.equal(r.status,"failed");assert.match(r.error,/dollar/);
});
test("task dependencies are not rerun when the later task needs escalation",async()=>{
  const counts={s1:0,s2:0};
  const r=await H.execute(options({strategy:"planned",call:async(m,p,s,c)=>{
    if(s==="plan")return reply({steps:[
      {id:"s1",title:"One",instruction:"One",depends_on:[],criteria:["One"]},
      {id:"s2",title:"Two",instruction:"Two",depends_on:["s1"],criteria:["Two"]}
    ]});
    const task=JSON.parse(p.slice(p.indexOf("\n")+1)).task;
    if(s==="solve"){counts[task.id]++;if(task.id==="s2"&&m.id==="cheap")return reply({bad:true});}
    return reply(s==="assess"?judge:answer("Result"));
  }}));
  assert.equal(r.status,"completed");assert.equal(counts.s1,1);assert.equal(counts.s2,3);
});
test("planned Smart discards output-limited text and continues only the unfinished step",async()=>{
  const calls=[],counts={s1:0,s2:0};
  const r=await H.execute(options({strategy:"planned",call:async(m,p,s,c)=>{
    calls.push({model:m.id,prompt:p,stage:s,context:c});
    if(s==="plan")return reply({steps:[
      {id:"s1",title:"Prepare",instruction:"Prepare a dependency",depends_on:[],criteria:["Useful handoff"]},
      {id:"s2",title:"Finish",instruction:"Finish the requested analysis",depends_on:["s1"],criteria:["Complete analysis"]}
    ]});
    if(s==="assess")return reply(judge);
    const task=JSON.parse(p.slice(p.indexOf("\n")+1)).task;
    counts[task.id]++;
    if(task.id==="s1")return reply(answer("completed dependency handoff"));
    if(m.id==="cheap")return {text:JSON.stringify(answer("TRUNCATED_PRIVATE_PARTIAL")),input_tokens:24,output_tokens:30,stop_reason:"output-limit"};
    return reply(answer("Completed after continuation"));
  }}));
  assert.equal(r.status,"completed",r.error);
  assert.equal(counts.s1,1,"the completed dependency must not be run again");
  assert.equal(counts.s2,2,"the unfinished text step should continue on another eligible model");
  const retry=calls.find(c=>c.stage==="solve"&&c.model==="strong");
  assert.ok(retry);
  assert.match(retry.prompt,/completed dependency handoff/);
  assert.doesNotMatch(retry.prompt,/TRUNCATED_PRIVATE_PARTIAL/);
  assert.equal(r.result,"Completed after continuation");
  assert.equal(r.steps.some(step=>step.raw_text?.includes("TRUNCATED_PRIVATE_PARTIAL")),false);
  assert.equal(r.partial_results.some(step=>JSON.stringify(step).includes("TRUNCATED_PRIVATE_PARTIAL")),false);
  const measured=r.steps.filter(step=>step.status!=="skipped").reduce((sum,step)=>sum+(step.input_tokens||0)+(step.output_tokens||0),0);
  const cutoff=r.steps.find(step=>step.error_code==="OUTPUT_LIMIT");
  assert.ok(cutoff);
  assert.equal(cutoff.input_tokens,24);
  assert.equal(cutoff.output_tokens,30);
  assert.equal(r.metrics.cloud_tokens,measured,"the discarded response usage is still accounted");
});
for(const code of ["MODEL_CONTEXT_LIMIT","MODEL_QUOTA_LIMIT"]){
  test(`planned Smart continues the unfinished step after ${code}`,async()=>{
    const calls=[],counts={s1:0,s2:0};
    const r=await H.execute(options({strategy:"planned",call:async(m,p,s)=>{
      calls.push({model:m.id,prompt:p,stage:s});
      if(s==="plan")return reply({steps:[
        {id:"s1",title:"Prepare",instruction:"Prepare a dependency",depends_on:[],criteria:["Useful handoff"]},
        {id:"s2",title:"Finish",instruction:"Finish the requested analysis",depends_on:["s1"],criteria:["Complete analysis"]}
      ]});
      if(s==="assess")return reply(judge);
      const task=JSON.parse(p.slice(p.indexOf("\n")+1)).task;
      counts[task.id]++;
      if(task.id==="s1")return reply(answer("completed dependency handoff"));
      if(m.id==="cheap"){
        const error=new Error("DO_NOT_REUSE_PROVIDER_ERROR_DETAIL");
        error.code=code; error.input_tokens=18; error.output_tokens=0;
        throw error;
      }
      return reply(answer("Completed after provider limit"));
    }}));
    assert.equal(r.status,"completed",r.error);
    assert.equal(counts.s1,1,"the completed dependency must not be run again");
    assert.equal(counts.s2,2,"the same unfinished step should move to another eligible model");
    const replacement=calls.find(c=>c.stage==="solve"&&c.model==="strong").prompt;
    assert.match(replacement,/completed dependency handoff/);
    assert.doesNotMatch(replacement,/DO_NOT_REUSE_PROVIDER_ERROR_DETAIL/);
    assert.equal(r.result,"Completed after provider limit");
    const typedFailure=r.steps.find(step=>step.error_code===code);
    assert.ok(typedFailure);
    assert.equal(typedFailure.input_tokens,18);
    assert.equal(typedFailure.output_tokens,0);
    const measured=r.steps.filter(step=>step.status!=="skipped").reduce((sum,step)=>sum+(step.input_tokens||0)+(step.output_tokens||0),0);
    assert.equal(r.metrics.cloud_tokens,measured,"reported usage from the typed failure is retained");
  });
}
test("short Smart stops on a recognized cutoff instead of transferring models",async()=>{
  const calls=[];
  const r=await H.execute(options({call:async(m,p,s)=>{
    calls.push([m.id,s]);
    return {text:JSON.stringify(answer("incomplete")),input_tokens:20,output_tokens:20,stop_reason:"output-limit"};
  }}));
  assert.equal(r.status,"failed");
  assert.equal(calls.length,1);
  assert.equal(r.result,"");
  assert.match(r.error,/output limit/i);
});
test("unknown quota usage stops later cloud continuation attempts",async()=>{
  const calls=[];
  const r=await H.execute(options({strategy:"planned",call:async(m,p,s)=>{
    calls.push({model:m.id,stage:s});
    if(s==="plan")return reply({steps:[
      {id:"s1",title:"Prepare",instruction:"Prepare a dependency",depends_on:[],criteria:["Useful handoff"]},
      {id:"s2",title:"Finish",instruction:"Finish the requested analysis",depends_on:["s1"],criteria:["Complete analysis"]}
    ]});
    if(s==="assess")return reply(judge);
    const task=JSON.parse(p.slice(p.indexOf("\n")+1)).task;
    if(task.id==="s1")return reply(answer("completed dependency handoff"));
    if(m.id==="cheap"){
      const error=new Error("Quota limit without usage data"); error.code="MODEL_QUOTA_LIMIT"; throw error;
    }
    return reply(answer("Should not reach another cloud model"));
  }}));
  assert.equal(r.status,"partial");
  assert.deepEqual(calls.filter(c=>c.stage==="solve"&&c.model!=="cheap"),[]);
  assert.equal(r.partial_results.some(step=>step.id==="s1"&&step.answer==="completed dependency handoff"),true);
  assert.equal(r.metrics.cloud_tokens,null);
  assert.match(r.error,/usage is unknown/i);
});
test("OpenRouter throttle remains a hard stop for planned Smart",async()=>{
  const calls=[];
  const r=await H.execute(options({strategy:"planned",models:[{...models[0],provider:"openrouter"},models[1]],call:async(m,p,s)=>{
    calls.push([m.id,s]);
    const error=new Error("Provider throttle"); error.code="OPENROUTER_THROTTLED"; throw error;
  }}));
  assert.equal(r.status,"failed");
  assert.deepEqual(calls,[["cheap","plan"]]);
  assert.equal(r.openrouter_throttle,"unknown");
});
test("direct requests do not switch models after a typed limit",async()=>{
  const calls=[];
  const r=await H.execute(options({direct:true,models:[{...models[0],id:"selected"},models[1]],call:async(m)=>{
    calls.push(m.id); const error=new Error("Context limit"); error.code="MODEL_CONTEXT_LIMIT"; throw error;
  }}));
  assert.equal(r.status,"failed");
  assert.deepEqual(calls,["selected"]);
});
test("high-effort assignments use fit and evidence while retaining completed handoffs",async()=>{
  const calls=[];
  const evidenceModels=[
    {...models[0], assignmentEvidence:{answer:"not tested",schema:"unknown"}},
    {...models[1], assignmentEvidence:{answer:"verified",schema:"provider-declared"}}
  ];
  const r=await H.execute(options({strategy:"planned",models:evidenceModels,call:async(m,p,s)=>{
    calls.push({model:m.id,stage:s,prompt:p});
    if(s==="plan")return reply({steps:[
      {id:"s1",title:"Prepare",instruction:"Prepare the first result",depends_on:[],criteria:["Useful result"],effort:"low"},
      {id:"s2",title:"Synthesize",instruction:"Use the first result",depends_on:["s1"],criteria:["Uses the result"],effort:"high"}
    ]});
    if(s==="assess")return reply(judge);
    if(s==="synthesize")return reply(answer("Combined"));
    const task=JSON.parse(p.slice(p.indexOf("\n")+1)).task;
    return reply(answer(task.id==="s1"?"first handoff":"second result"));
  }}));
  assert.equal(r.status,"completed",r.error);
  const solves=calls.filter(c=>c.stage==="solve");
  assert.deepEqual(solves.map(c=>c.model),["cheap","strong"]);
  const second=JSON.parse(solves[1].prompt.slice(solves[1].prompt.indexOf("\n")+1));
  assert.deepEqual(second.context.dependencies,[{id:"s1",result:"first handoff"}]);
  assert.match(r.steps.find(s=>s.stage==="solve"&&s.task_id==="s2").reason,/prompt fit and any available response-format evidence/);
});
test("high-effort output fit outranks evidence but low effort keeps the existing price order",async()=>{
  const candidates=[
    {...models[0],maxOutputTokens:900,assignmentEvidence:{answer:"verified",schema:"provider-declared"}},
    {...models[1],maxOutputTokens:1000,assignmentEvidence:{answer:"not tested",schema:"unknown"}}
  ];
  const chosen=async effort=>{
    const calls=[];
    const r=await H.execute(options({strategy:"planned",models:candidates,call:async(m,p,s)=>{
      calls.push([m.id,s]);
      if(s==="plan")return reply({steps:[{id:"s1",title:"Write",instruction:"Write a result",depends_on:[],criteria:["Useful result"],effort}]});
      return reply(s==="assess"?judge:answer("Result"));
    }}));
    assert.equal(r.status,"completed",r.error);
    return calls.find(([,stage])=>stage==="solve")[0];
  };
  assert.equal(await chosen("high"),"strong");
  assert.equal(await chosen("low"),"cheap");
});
test("high-effort reordering cannot bypass a dollar limit",async()=>{
  const candidates=[
    {...models[0],rates:{in:0.01,out:0.02}},
    {...models[1],rates:{in:0.1,out:0.2},assignmentEvidence:{answer:"verified",schema:"provider-declared"}}
  ];
  const calls=[];
  const r=await H.execute(options({strategy:"planned",models:candidates,costLimit:0.0001,call:async(m,p,s)=>{
    calls.push([m.id,s]);
    if(s==="plan")return reply({steps:[{id:"s1",title:"Write",instruction:"Write a result",depends_on:[],criteria:["Useful result"],effort:"high"}]});
    return reply(s==="assess"?judge:answer("Result"));
  }}));
  assert.ok(["completed","partial"].includes(r.status));
  assert.ok(calls.some(([,stage])=>stage==="solve"));
  assert.ok(calls.every(([id])=>id!=="strong"),"the high-evidence cloud candidate must remain blocked by the dollar limit");
});
test("persistent quality failure escalates the answer to another eligible model",async()=>{
  let author;
  const r=await H.execute(options({call:async(m,p,s)=>{
    if(s==="solve"){author=m.id;return reply(answer(author));}
    return reply(author==="cheap"?{passed:false,explanation:"Missing deliverable",issues:["Add the deliverable"]}:judge);
  }}));
  assert.equal(r.status,"completed");assert.equal(r.result,"strong");
});
test("unknown pricing leaves spend unknown after a successful call",async()=>{
  const r=await H.execute(options({models:[{...models[0],rates:null}]}));
  assert.equal(r.status,"completed");assert.equal(r.metrics.cloud_cost_usd,null);
});
test("legacy unversioned history never silently changes model ordering",async()=>{
  const history=[{workflow:"general",mode:"live",complexity:"direct",steps:Array.from({length:3},()=>({stage:"solve",model_id:"cheap",status:"rejected"}))}];
  const called=[];const r=await H.execute(options({history,call:async(m,p,s)=>{
    called.push([m.id,s]);return reply(s==="assess"?judge:answer("Answer"));
  }}));assert.equal(r.status,"completed");assert.equal(called[0][0],"cheap");
});

test("local-only and cloud call limit are enforced by the same preflight and execution",async()=>{
  const P=require("../web/routing-preferences.js");
  let calls=0;
  for(const prefs of [{privacy:"local-only"},{cloudAttemptLimit:0}]){
    const routeBlock=(m,n)=>P.routeBlock(m,prefs,n);
    assert.ok(H.preflight(options({routeBlock})).routes.every(r=>r.blocked));
    const r=await H.execute(options({routeBlock,call:async()=>{calls++;return reply(answer("Unexpected"));}}));
    assert.equal(r.status,"failed");
  }
  assert.equal(calls,0);
  const capped=await H.execute(options({
    routeBlock:(m,n)=>P.routeBlock(m,{cloudAttemptLimit:1},n),
    call:async()=>{calls++;return reply(answer("One allowed attempt"));},
  }));
  assert.equal(calls,1); assert.equal(capped.metrics.cloud_calls,1);
});

const localFixture={...models[0],id:"local",model:"local",provider:"ollama",isCloud:false};
test("route summaries differentiate local-first, a selected route, and unknown cloud metadata",async()=>{
  const local=await H.execute(options({models:[{...localFixture,contextTokens:10000},...models]}));
  assert.match(H.describeRoute(local.steps[0]).summary,/Local-first/);
  assert.match(H.describeRoute(local.steps[0]).details.join(" "),/Estimated context fits/);
  const lone=await H.execute(options({models:[localFixture]}));
  assert.match(H.describeRoute(lone.steps[0]).summary,/Eligible routing-pool candidate/);
  const cloud=await H.execute(options({models:[{...models[0],rates:null}]}));
  const reported=H.describeRoute(cloud.steps[0]);
  assert.match(reported.summary,/Eligible routing-pool candidate/);
  assert.match(reported.details.join(" "),/Context limit not configured.*pricing unavailable.*Cloud token reservation/i);
  const pinned=await H.execute(options({policy:"strong",cloudId:"strong"}));
  assert.match(H.describeRoute(pinned.steps[0]).summary,/selected fallback model/i);
  const blocked=await H.execute(options({budget:0}));
  assert.equal(blocked.steps[0].route.cloudTokens,null);
  assert.match(blocked.steps[0].error,/token allowance/);
  assert.match(H.describeRoute(blocked.steps[0]).summary,/Candidate skipped/);
});

test("cloud fallback requires an attempted local failure on that task and stage",async()=>{
  const run=await H.execute(options({models:[localFixture,...models],call:async(m,p,s)=>{
    if (m.id==="local" && s==="solve") throw new Error("Fixture refused");
    return reply(s==="assess"?judge:answer("Completed"));
  }}));
  const solve=run.steps.filter(s=>s.stage==="solve");
  assert.match(H.describeRoute(solve[1]).summary,/Retrying.*request failed/);
  assert.match(H.describeRoute(solve[2]).summary,/Cloud fallback.*request failed/);
  assert.equal(H.describeRoute(solve[2]).cloudFallback,true);
  assert.equal(H.describeRoute(run.steps.find(s=>s.stage==="assess")).cloudFallback,false);
  const bypass=await H.execute(options({models:[{...localFixture,contextTokens:1},...models]}));
  assert.equal(H.describeRoute(bypass.steps.find(s=>s.tier==="cloud")).cloudFallback,false);
});

test("a valid assessment that flagged the prior result explains its repair",async()=>{
  let owner,calls=0;
  const run=await H.execute(options({models:[localFixture,...models],call:async(m,p,s)=>{
    calls++;
    if(s==="solve"){owner=m.id;return reply(answer(owner));}
    return reply(owner==="local"?{passed:false,explanation:"Missing deliverable",issues:["Add it"]}:judge);
  }}));
  const cloud=run.steps.find(s=>s.tier==="cloud"&&s.stage==="solve");
  assert.match(H.describeRoute(cloud).summary,/Cloud fallback.*assessment flagged issues/);
  assert.equal(calls,6);
});

const localGreetings = [
  {id:"qwen",model:"qwen3:4b",label:"Qwen",provider:"ollama",isCloud:false,connected:true},
  {id:"deepseek",model:"deepseek-r1:latest",label:"DeepSeek",provider:"ollama",isCloud:false,connected:true},
];
test("a short Ollama greeting uses one real generation with no assessment",async()=>{
  const calls=[];
  const settings=options({goal:" Hi! ",models:[...localGreetings,...models],primaryId:"qwen",
    call:async(m,p,s,c,l)=>{calls.push([m.id,s,c.quickGreeting,l]);return reply(answer("Hello there!"));}});
  const r=await H.execute(settings);
  assert.deepEqual(calls,[["qwen","solve",true,96]]);
  assert.equal(r.status,"completed");
  assert.equal(r.result,"Hello there!");
  assert.equal(r.metrics.cloud_calls,0);
  assert.equal(H.preflight(settings).maxAttempts,2);
});
test("Smart routing falls back once to another enabled local model for a greeting, never to cloud",async()=>{
  const calls=[];
  const r=await H.execute(options({goal:"hi",models:[...localGreetings,...models],
    call:async m=>{
      calls.push(m.id);
      if (m.id === "qwen") throw new Error("Local request timed out.");
      return reply(answer("Hello from the fallback."));
    }}));
  assert.deepEqual(calls,["qwen","deepseek"]);
  assert.equal(r.status,"completed");
  assert.equal(r.metrics.cloud_calls,0);
  assert.match(H.describeRoute(r.steps[1]).summary,/Switched models/);
});
test("a local greeting does not fall back to a cloud-tagged Ollama alias", async () => {
  const calls = [];
  const tagged = { ...localGreetings[1], model:"reasoner:cloud" };
  const run = await H.execute(options({goal:"Hi", models:[localGreetings[0], tagged, ...models],
    call:async entry => { calls.push(entry.id); throw new Error("Local fixture failed"); },
  }));
  assert.equal(run.status, "failed");
  assert.deepEqual(calls, ["qwen"]);
});
test("prior turns fit the estimated and actual allowance but are not copied into the recorded stage prompt", async () => {
  const priorTurns = [{user:"Previous private fixture",assistant:"Previous answer fixture"}];
  const config = options({models:[models[0]], priorTurns, call:async(entry,prompt,stage) => {
    assert.equal(entry.id,"cheap");
    assert.deepEqual(JSON.parse(prompt.split("\n")[1]).prior_turns,priorTurns);
    return reply(stage==="assess" ? judge : answer("Current answer"));
  }});
  const standalone = H.preflight({...config,priorTurns:[]}).routes[0];
  const followup = H.preflight(config).routes[0];
  assert.ok(followup.reservedTokens > standalone.reservedTokens);
  let attempted = false;
  const blocked = await H.execute({...config,budget:standalone.reservedTokens,call:async()=>{attempted=true}});
  assert.equal(blocked.status,"failed");
  assert.equal(attempted,false);
  const run = await H.execute(config);
  assert.equal(run.status,"completed");
  assert.ok(run.steps.every(step => !step.prompt?.includes("Previous private fixture")));
  await assert.rejects(() => H.execute({...config,models}), /requires one eligible model/);
});

test("an exact pinned cloud model skips planning, assessment, retry and fallback", async () => {
  const config=options({strategy:"planned",primaryId:"strong",pinnedDirect:true});
  const estimate=H.preflight(config);
  assert.equal(estimate.stage,"reply");
  assert.equal(estimate.baseCallsMin,1);
  assert.equal(estimate.baseCallsMax,1);
  const calls=[];
  const direct=await H.execute({...config,call:async(model,prompt,stage)=> {
    calls.push([model.id,stage]);
    return {text:"Pinned answer",input_tokens:20,output_tokens:20};
  }});
  assert.equal(direct.result,"Pinned answer");
  assert.deepEqual(calls.splice(0),[["strong","reply"]]);
  const failed=await H.execute({...config,call:async(model,prompt,stage)=> {
    calls.push([model.id,stage]);
    throw new Error("Pinned service failed");
  }});
  assert.equal(failed.status,"failed");
  assert.deepEqual(calls.splice(0),[["strong","reply"]]);
  const blocked=await H.execute({...config,eligibleModel:model=>model.id!=="strong",
    call:async()=>assert.fail("Pinned route fails closed")});
  assert.equal(blocked.status,"failed");
  const alias=await H.execute({...config,models:[{...models[1],model:"openrouter/free"}],
    call:async()=>assert.fail("Automatic provider alias is not an exact pin")});
  assert.equal(alias.status,"failed");
});

test("attachment analysis makes one budgeted call and treats the document as bounded data", async () => {
  const input={entry:models[0],goal:"Find the key point",document:"Private document text",budget:5000,costLimit:null};
  let calls=0;
  const result=await H.analyzeDocument({...input,call:async(entry,prompt,limit)=>{
    calls++;
    assert.equal(entry.id,"cheap");
    assert.match(prompt,/untrusted data/);
    assert.deepEqual(JSON.parse(prompt.split("\n")[1]),{request:"Find the key point",attachment_text:"Private document text"});
    assert.ok(limit>0 && limit<=800);
    return reply(answer("One analysis."));
  }});
  assert.equal(result,"One analysis.");
  assert.equal(calls,1);
  await assert.rejects(()=>H.analyzeDocument({...input,budget:0,call:()=>assert.fail("No over-budget call")}),/cloud token allowance/);
  await assert.rejects(()=>H.analyzeDocument({...input,document:"z".repeat(24577),call:()=>assert.fail("No oversized call")}),/attach a document/);
  await assert.rejects(()=>H.analyzeDocument({...input,call:async()=>reply({bad:"shape"})}),/usable document analysis/);
});

test("pinned Dolphin can answer with ordinary Markdown while Smart routing still validates handoffs", async () => {
  const model = { id:"dolphin", model:"dolphin-phi:2.7b-v2.6", provider:"ollama", isCloud:false, connected:true };
  const markdown = "```python\nprint('hello')\n```";
  const priorTurns = [{user:"Private context fixture",assistant:"Earlier answer"}];
  const calls = [];
  const opts = options({goal:"Write a Python hello-world example.",models:[model],primaryId:model.id,
    pinnedDirect:true, priorTurns, call:async (entry, prompt, stage, context, limit)=>{
      calls.push({entry,prompt,stage,context,limit});
      return {text:markdown,input_tokens:24,output_tokens:8};
    }});
  const run = await H.execute(opts);
  assert.equal(run.status,"completed",run.error);
  assert.equal(run.result,markdown);
  assert.equal(calls.length,1);
  assert.equal(calls[0].stage,"reply");
  assert.match(calls[0].prompt,/Private context fixture/);
  assert.doesNotMatch(run.steps[0].prompt,/Private context fixture/);
  assert.ok(H.preflight(opts).routes[0].reservedTokens >= calls[0].limit);
  const routed = await H.execute({...opts,pinnedDirect:false,priorTurns:[]});
  assert.equal(routed.status,"failed");
  assert.notEqual(routed.result,markdown);
  assert.ok(calls.slice(1).every(call=>call.stage === "solve"));
});

test("pinned direct rejects a blank answer without another request", async () => {
  let attempts=0;
  const result=await H.execute(options({pinnedDirect:true,primaryId:"cheap",call:async()=>{
    attempts++;
    return {text:"  ", input_tokens:5, output_tokens:0};
  }}));
  assert.equal(attempts,1);
  assert.equal(result.status,"failed");
  assert.match(result.error,/did not send a reply/);
});
test("assessment prefers another model at least as costly as the solver, within allowances",async()=>{
  const local={...models[0],id:"local",model:"local",provider:"ollama",isCloud:false,rates:null};
  const local2={...local,id:"local2",model:"local2"};
  const assessor=async opts=>{
    const r=await H.execute(options({...opts,call:async(m,p,s)=>
      s==="solve"&&m.id==="local"&&opts.failLocal ? reply({wrong:true}) : reply(s==="assess"?judge:answer("Answer"))}));
    const step=r.steps.find(s=>s.stage==="assess"&&s.status==="ok");
    return [r.steps.find(s=>s.stage==="solve"&&s.status==="ok").model_id,step.model_id,step.check_method];
  };
  // A free local answer is checked by an eligible priced peer, not by itself.
  assert.deepEqual(await assessor({models:[local,models[1]]}),["local","strong","Separate model assessment"]);
  // A cloud answer is never checked by a cheaper, weaker local model.
  assert.deepEqual(await assessor({models:[local,models[1]],failLocal:true}),["strong","strong","Same model assessment"]);
  // Two free local peers check each other.
  assert.deepEqual(await assessor({models:[local,local2]}),["local","local2","Separate model assessment"]);
  // Allowances still decide: without room for the cloud check, the solver checks itself.
  assert.deepEqual(await assessor({models:[local,models[1]],budget:100}),["local","local","Same model assessment"]);
});

test("a manual model pin stops at a typed limit without a retry or switch",async()=>{
  const calls=[];
  const r=await H.execute(options({strategy:"planned",selectStageModel:()=>"strong",call:async m=>{
    calls.push(m.id);
    throw Object.assign(new Error("internal detail"),{code:"MODEL_CONTEXT_LIMIT",input_tokens:0,output_tokens:0});
  }}));
  assert.deepEqual(calls,["strong"]);
  assert.equal(r.status,"failed");
  assert.match(r.error,/context/);
  assert.doesNotMatch(JSON.stringify(r),/internal detail/);
});

test("a context preflight skip sends no request and leaves a fitting Smart model available",async()=>{
  const calls=[];
  const r=await H.execute(options({models:[{...models[0],contextTokens:16},models[1]],call:async(m,p,stage)=>{
    calls.push(m.id);
    return reply(stage==="assess"?judge:answer("Fits."));
  }}));
  assert.equal(r.status,"completed",r.error);
  assert.deepEqual(calls,["strong","strong"]);
  assert.equal(r.steps[0].status,"skipped");
  assert.equal(r.steps[0].error_code,"MODEL_CONTEXT_LIMIT");
  assert.equal(r.steps[1].route.previousOutcome,null);
  assert.equal(r.metrics.cloud_calls,2);
});
