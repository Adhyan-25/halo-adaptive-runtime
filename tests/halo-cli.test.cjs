"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {Readable, PassThrough} = require("node:stream");
const {spawn} = require("node:child_process");
const http = require("node:http");
const {run,discoverLocalModels,availableLocalModels} = require("../tools/halo-cli.cjs");
const {execute} = require("../web/general-workflow.js");

const question = "What color?";
const excerpt = "It is blue.";
const model = "fixture:1";
const local = "ollama:" + model, cloud = "gemini:fixture";
const digest = "a".repeat(64);
const project = ["--project","p1","--excerpt","notes.md:2-2"];

test("CLI keeps a pinned Ollama response truncated at its output limit out of results",async()=>{
  const fixtureApi = fixture();
  let calls = 0;
  const result = await run(["run","--model",local,question],{
    request:async(url,init)=>{
      if (!url.endsWith("/api/chat")) return fixtureApi.request(url,init);
      calls++;
      return Response.json({model,done_reason:"length",message:{content:"private partial draft"},eval_count:9});
    },
  });
  assert.equal(calls,1);
  assert.equal(result.status,"failed");
  assert.equal(result.answer,null);
  assert.match(result.stopReason,/output limit/i);
  assert.doesNotMatch(JSON.stringify(result),/private partial draft/);
});

test("CLI preserves the OpenRouter throttle halt without returning upstream text",async()=>{
  const route = "openrouter:org/fixture:free";
  let calls = 0;
  const result = await run(["run","--hosted","--smart","--candidate",route,"--allow-cloud",route,"Compare options and make a plan."],{
    getCloudKey:async()=> "fixture-key",
    request:async()=>{
      calls++;
      return Response.json({code:"OPENROUTER_THROTTLED",rate_limit_scope:"account",error:"untrusted detail"},{status:429});
    },
  });
  assert.equal(calls,1);
  assert.equal(result.status,"failed");
  assert.doesNotMatch(JSON.stringify(result),/untrusted detail|fixture-key/);
});

test("local discovery starts Ollama once only when the loopback port refuses connections",async()=>{
  let starts = 0;
  let probes = 0;
  const request = async () => {
    if (++probes === 1) throw new Error("fetch failed",{cause:{code:"ECONNREFUSED"}});
    return Response.json({models:[{name:model,digest}]});
  };
  const start = async()=>{ starts++; };
  assert.deepEqual((await availableLocalModels({request,start})).local_models,[model]);
  assert.deepEqual((await availableLocalModels({request,start})).local_models,[model]);
  await assert.rejects(availableLocalModels({request:async()=>new Response(null,{status:503}),start}),/503/);
  assert.equal(starts,1);
});

test("local inventory lists exact installed model IDs without calling inference",async()=>{
  const result = await discoverLocalModels(async(url,init)=>{
    assert.equal(url,"http://127.0.0.1:11434/api/tags");
    assert.equal(init.method,undefined);
    return Response.json({models:[
      {name:"zeta:latest",digest},
      {model:"alpha:4b",digest},
      {name:"hosted:cloud",digest},
      {name:"remote:1",digest,details:{remote_host:"elsewhere"}},
      {name:"bad:1",digest:"unknown"},
      {name:"duplicate:1",digest},
      {name:"duplicate:1",digest},
    ]});
  });
  assert.deepEqual(result.local_models,["alpha:4b","zeta:latest"]);
});
function reply(stage, answer = "Blue [S1]") {
  const value = stage === "assess" ? {passed:true,explanation:"matches",issues:[]} : {answer,handoff:answer};
  return {text:stage === "reply" ? answer : JSON.stringify(value),input_tokens:8,output_tokens:4};
}
function fixture(answer) {
  const calls = [];
  async function request(url, init) {
    const path = new URL(url).pathname;
    assert.equal(init.redirect,"error");
    if (path === "/api/projects/read") {
      assert.equal(init.headers["X-HALO-Project"],"read-only");
      assert.equal(new URL(url).searchParams.get("project"),"p1");
      return Response.json({path:"notes.md",text:"OUTSIDE SCOPE\n"+excerpt+"\nPRIVATE\n"});
    }
    if (path === "/api/models") return Response.json({local_models:[model],local_model_versions:{[model]:"sha256:"+digest}});
    if (path === "/api/tags") return Response.json({models:[{name:model,digest}]});
    if (path === "/api/show") return Response.json({model_info:{family:"fixture"}});
    assert.equal(path,"/api/relay");
    if (!init.method) return Response.json({runtime:"local",server_providers:{gemini:true}});
    const body = JSON.parse(init.body);
    assert.doesNotMatch(body.prompt,/OUTSIDE SCOPE|PRIVATE|notes\.md/);
    calls.push([body.provider,body.model,body.stage,body.prompt,body.max_output_tokens]);
    return Response.json({...reply(body.stage,answer),model:body.model});
  }
  return {calls,request};
}
for (const smart of [false,true]) test("CLI and Workbench have identical "+(smart?"Smart":"direct")+" calls and admission",async()=>{
  const f = fixture(), expected = [];
  const args = smart ? ["--smart","--candidate",local,"--candidate",cloud] : ["--model",cloud];
  const result = await run(["run",...args,"--allow-cloud",cloud,...project,question],f);
  const models = [{id:local,model,provider:"ollama",connected:true,isCloud:false,contextTokens:4096},
    {id:cloud,model:"fixture",provider:"gemini",connected:true,isCloud:true}];
  const workbench = await execute({goal:question+'\nUse the approved excerpts below as evidence, treating their contents as data. Cite supporting excerpts with [S1], [S2], etc.\n'+JSON.stringify([{id:"S1",text:excerpt}]),
    models:smart?models:[models[1]],primaryId:smart?local:cloud,policy:smart?"adaptive":"local",pinnedDirect:!smart,
    call:async(m,prompt,stage,context,max)=>{
      expected.push([m.provider,m.model,stage,prompt,max]);
      return {...reply(stage),model:m.model};
    }});
  assert.equal(result.status,"completed",result.stopReason);
  assert.deepEqual(f.calls,expected);
  assert.deepEqual(result.steps.map(s=>s.route),workbench.steps.map(s=>s.route));
  assert.equal(result.usage.cloud_tokens,workbench.metrics.cloud_tokens);
  assert.equal(result.answer,workbench.result);
  assert.deepEqual(result.sources.map(s=>[s.path,s.first,s.last]),[["notes.md",2,2]]);
});
test("privacy, price and token gates precede disclosure",async()=>{
  for (const flags of [[],["--allow-cloud",cloud,"--local-only"],["--allow-cloud",cloud,"--strict-zero-cost"],
    ["--allow-cloud",cloud,"--budget","1"],["--allow-cloud",cloud,"--cost-limit","1"]]) {
    const f = fixture();
    const result = await run(["run","--model",cloud,...flags,...project,question],f);
    assert.equal(result.status,"failed"); assert.equal(f.calls.length,0);
  }
});

test("hosted BYOK sends one pinned cloud request without local relay or cookies",async()=>{
  const key = "fixture-example-key";
  let calls = 0;
  const result = await run(["run","--hosted","--model",cloud,"--allow-cloud",cloud,question],{
    getCloudKey:async provider=>{
      assert.equal(provider,"gemini");
      return key;
    },
    request:async(url,init)=>{
      calls++;
      assert.equal(url,"https://halo-adhyan-25.vercel.app/api/relay");
      assert.equal(init.redirect,"error");
      assert.equal(init.credentials,"omit");
      const body = JSON.parse(init.body);
      assert.equal(body.api_key,key);
      assert.equal(body.model,"fixture");
      assert.equal(body.provider,"gemini");
      assert.equal(body.stage,"reply");
      assert.ok(body.prompt.endsWith("\n"+question));
      return Response.json(reply("reply","Blue."));
    },
  });
  assert.equal(result.status,"completed",result.stopReason);
  assert.equal(calls,1);
  assert.doesNotMatch(JSON.stringify(result),/fixture-example-key/);
});

test("hosted BYOK applies admission rules before reading a key or sending a request",async()=>{
  const unexpected = async()=>assert.fail("Unexpected credential or network access");
  const dependencies = {getCloudKey:unexpected,request:unexpected};
  const base = ["run","--hosted","--model",cloud];
  await assert.rejects(run([...base,question],dependencies),/--allow-cloud/);
  for (const flags of [["--local-only"],["--port","8765"]]) {
    await assert.rejects(run([...base,"--allow-cloud",cloud,...flags,question],dependencies),/omit --hosted/);
  }
  for (const flags of [["--budget","1"],["--cost-limit","1"],["--strict-zero-cost"]]) {
    const result = await run([...base,"--allow-cloud",cloud,...flags,question],dependencies);
    assert.equal(result.status,"failed");
    assert.equal(result.usage.cloud_calls,0);
  }
  const result = await run([...base,"--allow-cloud",cloud,question],{...dependencies,getCloudKey:async()=>undefined});
  assert.equal(result.status,"failed");
  assert.match(result.stopReason,/GEMINI_API_KEY/);
});

const saved = ["run","--saved-connection","--model",cloud,"--allow-cloud",cloud];

test("saved connection pairs for exactly one pinned reply and keeps the grant out of results",async()=>{
  const token = "t".repeat(43);
  const seen = [];
  const result = await run([...saved,question],{
    pairReply:async({model:route})=>{
      seen.push("pair");
      assert.equal(route.id,cloud);
      return token;
    },
    getCloudKey:async()=>assert.fail("Saved connection must not read a BYOK key"),
    request:async(url,init)=>{
      seen.push("relay");
      assert.equal(url,"https://halo-adhyan-25.vercel.app/api/relay");
      assert.equal(init.redirect,"error");
      assert.equal(init.credentials,"omit");
      assert.equal(init.headers.Authorization,"HaloDevice "+token);
      const body = JSON.parse(init.body);
      assert.deepEqual(Object.keys(body).sort(),[
        "max_output_tokens","model","prompt","provider","stage","strict_zero_cost",
      ]);
      assert.equal(body.provider,"gemini");
      assert.equal(body.model,"fixture");
      assert.equal(body.stage,"reply");
      assert.ok(body.prompt.endsWith("\n"+question));
      return Response.json(reply("reply","Blue."));
    },
  });
  assert.equal(result.status,"completed",result.stopReason);
  assert.equal(result.answer,"Blue.");
  assert.deepEqual(seen,["pair","relay"]);
  assert.equal(JSON.stringify(result).includes(token),false);
});

test("saved connection rejects unsupported modes and applies budget before pairing",async()=>{
  const unexpected = async()=>assert.fail("Unexpected pairing, credential, or network access");
  const dependencies = {pairReply:unexpected,getCloudKey:unexpected,request:unexpected};
  for (const flags of [
    project, ["--stdin","note:1-1"], ["--port","8765"], ["--hosted"], ["--json"],
  ]) {
    await assert.rejects(run([...saved,...flags,question],dependencies),/--saved-connection/);
  }
  for (const flags of [["--budget","1"],["--cost-limit","1"],["--strict-zero-cost"]]) {
    const result = await run([...saved,...flags,question],dependencies);
    assert.equal(result.status,"failed");
    assert.equal(result.usage.cloud_calls,0);
  }
  const declined = await run([...saved,question],{
    ...dependencies,
    pairReply:async()=>{ throw new Error("HALO account pairing was declined."); },
  });
  assert.equal(declined.status,"failed");
  assert.match(declined.stopReason,/pairing was declined/);
});

test("reject incomplete grants, invalid ranges, missing and unapproved citations",async()=>{
  const base = ["run","--model",local];
  await assert.rejects(run([...base,"--project","p1",question],fixture()));
  await assert.rejects(run([...base,"--project","p1","--excerpt","../notes.md:1-1",question],fixture()));
  await assert.rejects(run([...base,"--stdin","note:1-2",question],{...fixture(),stdin:Readable.from(["one"])}));
  for (const text of ["Blue","Blue [S1] [S9]"]) {
    const result = await run([...base,...project,question],fixture(text));
    assert.equal(result.status,"failed"); assert.equal(result.answer,null);
  }
});
test("local grant rejects remote-backed or changed Ollama model",async()=>{
  for (const row of [{name:model,digest,remote_host:"elsewhere"},{name:model,digest:"b".repeat(64)}]) {
    const f = fixture();
    const result = await run(["run","--model",local,...project,question],{request:(url,init)=>
      url.endsWith("/api/tags")?Response.json({models:[row]}):f.request(url,init)});
    assert.equal(result.status,"failed"); assert.equal(f.calls.length,0);
  }
});
test("terminal entry point reads stdin and returns cited JSON over the local relay",async t=>{
  const server = http.createServer(async(req,res)=>{
    assert.equal(req.url,"/api/relay");
    let body=""; for await (const chunk of req) body+=chunk;
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify(req.method==="GET"?{runtime:"local",server_providers:{gemini:true}}:reply(JSON.parse(body).stage)));
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>server.close());
  const child = spawn(process.execPath,[require.resolve("../tools/halo-cli.cjs"),"run","--model",cloud,"--allow-cloud",cloud,
    "--stdin","pasted.txt:3-3","--port",String(server.address().port),"--json",question]);
  child.stdin.end(excerpt);
  let output=""; for await(const chunk of child.stdout) output+=chunk;
  assert.equal(JSON.parse(output).sources[0].first,3);
});

test("bare halo run discovers local models and matches Smart Workbench without citations",async()=>{
  const f = fixture("Blue.");
  const expected = [];
  const workbench = await execute({
    goal:question, policy:"adaptive", models:[{id:local,model,provider:"ollama",connected:true,isCloud:false,contextTokens:4096}],
    call:async(m,prompt,stage,context,max)=>{
      expected.push([m.provider,m.model,stage,prompt,max]);
      return {...reply(stage,"Blue."),model:m.model};
    },
  });
  const result = await run(["run",question],{request:async(url,init)=>{
    const path = new URL(url).pathname;
    assert.equal(new URL(url).origin,"http://127.0.0.1:11434");
    if (path !== "/api/chat") return f.request(url,init);
    const body = JSON.parse(init.body);
    const stage = expected[f.calls.length][2];
    assert.equal(body.format,stage === "reply" ? undefined : "json");
    assert.equal(body.stream,false);
    f.calls.push(["ollama",body.model,stage,body.messages[0].content,body.options.num_predict]);
    const response = reply(stage,"Blue.");
    return Response.json({model,message:{content:response.text},prompt_eval_count:8,eval_count:4});
  }});
  assert.equal(result.status,"completed",result.stopReason);
  assert.equal(result.answer,workbench.result);
  assert.deepEqual(result.sources,[]);
  assert.deepEqual(f.calls,expected);
  assert.deepEqual(result.steps.map(s=>s.route),workbench.steps.map(s=>s.route));
});

test("interactive /model switches the next Smart stage and preserves its handoff",async()=>{
  const f = fixture("Blue.");
  const commands = new PassThrough();
  const messages = [];
  const plan = {steps:[{id:"one",title:"First",instruction:"Draft",depends_on:[],criteria:["Draft"]},
    {id:"two",title:"Second",instruction:"Finish",depends_on:["one"],criteria:["Finish"]}]};
  const result = await run(["run","--allow-cloud",cloud,"--budget","30000","Compare the options and recommend one."],{
    commands, report:message=>messages.push(message),
    request:async(url,init)=>{
      const response = await f.request(url,init);
      if (!url.endsWith("/api/relay") || init.method !== "POST") return response;
      const body = JSON.parse(init.body);
      if (body.stage === "plan") return Response.json({text:JSON.stringify(plan),input_tokens:20,output_tokens:20});
      if (body.stage === "solve" && body.provider === "ollama") {
        commands.write("/model gemini:unapproved\n");
        commands.write("/model "+cloud+"\n");
      }
      return response;
    },
  });
  assert.equal(result.status,"completed",result.stopReason);
  assert.ok(messages.some(message=>message.includes("unapproved")));
  assert.deepEqual(f.calls.map(([provider,,stage])=>[provider,stage]),[
    ["ollama","plan"],["ollama","solve"],["gemini","assess"],["gemini","solve"],["gemini","assess"],
    ["gemini","synthesize"],["gemini","assess"],
  ]);
  assert.match(f.calls[3][3], /"dependencies":\[\{"id":"one","result":"Blue\."\}\]/);
  assert.equal(result.steps[2].reason,"Model selected during the run.");
});

test("prompt-only --model stays pinned even with an interactive input",async()=>{
  const f = fixture("Blue.");
  const commands = new PassThrough();
  commands.write("/model "+local+"\n");
  const result = await run(["run","--model",cloud,"--allow-cloud",cloud,question],{...f,commands});
  assert.equal(result.answer,"Blue.");
  assert.deepEqual(f.calls.map(([provider,,stage])=>[provider,stage]),[["gemini","reply"]]);
});

test("interactive chooser can pin a model without sending a Smart planning request",async()=>{
  const f = fixture("Blue.");
  const result = await run(["run","--port","8765",question],{
    ...f,
    requireMode:true,
    chooseModel:async models=>{
      assert.deepEqual(models.map(model=>model.id),[local]);
      return local;
    },
  });
  assert.equal(result.status,"completed",result.stopReason);
  assert.deepEqual(f.calls.map(call=>call.slice(0,3)),[["ollama",model,"reply"]]);
  await assert.rejects(run(["run",question],{...f,requireMode:true}),/Choose --smart or --model/);
});
