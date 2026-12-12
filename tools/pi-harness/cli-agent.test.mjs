import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "../halo-cli.cjs";

const model="math:latest";
const id="ollama:"+model;
for (const smart of [false,true]) test("CLI runs real Pi through "+(smart?"Smart and assessment":"a direct pin"),async()=>{
  const chats=[];
  const result=await run(["run","--agent",...(smart?["--smart"]:["--model",id]),"Calculate 6 times 7"],{
    request:async(url,init)=>{
      assert.equal(new URL(url).origin,"http://127.0.0.1:11434");
      assert.equal(init.redirect,"error");
      const body=init.body && JSON.parse(init.body);
      if (url.endsWith("/api/tags")) return Response.json({models:["basic:latest",model].map(name=>({name,digest:"a".repeat(64),size:100}))});
      if (url.endsWith("/api/show")) return Response.json({model_info:{},capabilities:body.model===model?["tools"]:[]});
      assert.ok(url.endsWith("/api/chat"));
      assert.equal(body.model,model);
      chats.push(body);
      const message={role:"assistant",content:""};
      if(chats.length===1) message.tool_calls=[{function:{name:"calculate",arguments:{operation:"multiply",a:6,b:7}}}];
      else if(chats.length===2) {
        assert.equal(body.messages.at(-1).role,"tool");
        assert.match(body.messages.at(-1).content,/42/);
        message.content=smart?JSON.stringify({answer:"42",handoff:"42"}):"42";
      } else message.content=JSON.stringify({passed:true,explanation:"Correct.",issues:[]});
      return Response.json({model,done:true,message,prompt_eval_count:10,eval_count:5});
    }
  });
  assert.equal(result.answer,"42",JSON.stringify(result));
  assert.deepEqual(result.steps.map(s=>s.stage),smart?["solve","assess"]:["reply"]);
  assert.deepEqual(result.steps[0].agent,{modelCalls:2,toolCalls:1});
  assert.equal(chats.length,smart?3:2);
  assert.equal(result.usage.cloud_calls,0);
});

test("agent refuses cloud, relay and source options before discovery", async()=>{
  for(const args of [["--model","gemini:fixture"],["--smart","--port","8765"],["--smart","--stdin","a:1-1"],
    ["--smart","--allow-cloud","gemini:fixture","--hosted"]]){
    await assert.rejects(run(["run","--agent",...args,"Prompt"],{request:()=>assert.fail()}),/plain prompt and local/);
  }
});

test("CLI reads only explicitly selected image and document files and stays local", async()=>{
  const directory=await mkdtemp(join(tmpdir(),"halo-pi-attachments-"));
  try {
    const imagePath=join(directory,"selected.webp");
    const documentPath=join(directory,"selected.md");
    const otherImage=join(directory,"other.png");
    const otherDocument=join(directory,"other.txt");
    const imageBytes=Buffer.concat([Buffer.from("RIFF"),Buffer.from([4,0,0,0]),Buffer.from("WEBP")]);
    await writeFile(imagePath,imageBytes);
    await writeFile(documentPath,"Selected document: seven times six is 42.\nOnly this text should be read.");
    await writeFile(otherImage,Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
    await writeFile(otherDocument,"Do not read this other file.");
    const chats=[];
    const result=await run(["run","--agent","--model",id,"--image",imagePath,"--document",documentPath,
      "Use the selected image and document to answer."],{
      request:async(url,init)=>{
        assert.equal(new URL(url).origin,"http://127.0.0.1:11434","attachments must never be sent to a cloud or relay endpoint");
        assert.equal(init.redirect,"error");
        const body=init.body && JSON.parse(init.body);
        if(url.endsWith("/api/tags")) return Response.json({models:[{name:model,digest:"a".repeat(64),size:100}]});
        if(url.endsWith("/api/show")) return Response.json({model_info:{},capabilities:["tools","vision"]});
        assert.ok(url.endsWith("/api/chat"));
        assert.equal(body.model,model);
        chats.push(body);
        const user=body.messages.find(message=>message.role==="user");
        assert.deepEqual(user.images,[imageBytes.toString("base64")]);
        assert.equal(user.images[0].startsWith("data:"),false);
        assert.ok(body.tools.some(tool=>tool.function.name==="read_document"));
        assert.ok(body.tools.some(tool=>tool.function.name==="search_document"));
        const message={role:"assistant",content:""};
        if(chats.length===1) message.tool_calls=[{function:{name:"read_document",arguments:{offset:0}}}];
        else if(chats.length===2){
          assert.ok(body.messages.some(m=>m.role==="tool"&&m.content.includes("Selected document")));
          assert.ok(!body.messages.some(m=>m.role==="tool"&&m.content.includes("other file")));
          message.tool_calls=[{function:{name:"search_document",arguments:{query:"seven times six"}}}];
        } else {
          assert.ok(body.messages.some(m=>m.role==="tool"&&m.content.includes("seven times six")));
          message.content="The selected document says seven times six is 42.";
        }
        return Response.json({model,done:true,message,prompt_eval_count:10,eval_count:5});
      }
    });
    assert.equal(result.answer,"The selected document says seven times six is 42.",JSON.stringify(result));
    assert.equal(result.steps[0].agent.modelCalls,3);
    assert.equal(result.steps[0].agent.toolCalls,2);
    assert.equal(result.steps[0].agent.documentCalls,2);
    assert.equal(result.usage.cloud_calls,0);
    assert.equal(chats.length,3);
    assert.equal((await readFile(imagePath)).toString("base64"),imageBytes.toString("base64"));
    assert.equal((await readFile(otherDocument,"utf8")).includes("other file"),true);
  } finally {
    await rm(directory,{recursive:true,force:true});
  }
});

test("planned Pi stages switch models on cutoff and carry only completed handoffs",async()=>{
  const solves=[];
  const result=await run(["run","--agent","--smart","First calculate six times seven then explain the result."],{
    request:async(url,init)=>{
      if (url.endsWith("/api/tags")) return Response.json({models:["a:latest","b:latest"].map(name=>({name,size:100,digest:name[0].repeat(64)}))});
      if (url.endsWith("/api/show")) return Response.json({model_info:{},capabilities:["tools"]});
      const {model,messages}=JSON.parse(init.body);
      const prompt=messages.find(m=>m.role==="user").content;
      assert.doesNotMatch(prompt,/unfinished draft/);
      let text, calls, done_reason="stop";
      if(prompt.startsWith("Return JSON")) text={steps:[
        {id:"s1",title:"Calculate",instruction:"Multiply six by seven",depends_on:[],criteria:["Correct number"]},
        {id:"s2",title:"Explain",instruction:"Explain the result",depends_on:["s1"],criteria:["Useful explanation"]}
      ]};
      else if(prompt.startsWith("Assess")) text={passed:true,explanation:"Correct.",issues:[]};
      else {
        const {task,context}=JSON.parse(prompt.split("\n")[1]);
        if(messages.at(-1).role!=="tool") solves.push([model,task.id]);
        if(task.id==="s1" && messages.at(-1).role!=="tool")
          calls=[{function:{name:"calculate",arguments:{operation:"multiply",a:6,b:7}}}];
        else if(task.id==="s1"){
          assert.equal(messages.at(-1).content,"42");
          text={answer:"42",handoff:"Product is 42"};
        } else if(task.id==="s2"){
          assert.equal(context.dependencies[0].result,"Product is 42");
          assert.ok(!messages.some(m=>m.role==="tool"));
          if(model==="a:latest") { done_reason="length"; text={answer:"unfinished draft",handoff:"incomplete"}; }
          else text={answer:"Six groups of seven",handoff:"Six groups"};
        } else text={answer:"Six groups of seven make 42.",handoff:"42"};
      }
      return Response.json({model,done:true,done_reason,prompt_eval_count:10,eval_count:5,
        message:{role:"assistant",content:text?JSON.stringify(text):"",tool_calls:calls}});
    }
  });
  assert.equal(result.answer,"Six groups of seven make 42.",JSON.stringify(result));
  assert.deepEqual(solves.slice(0,3),[["a:latest","s1"],["a:latest","s2"],["b:latest","s2"]]);
  assert.match(result.steps.find(s=>s.model==="b:latest" && s.stage==="solve").reason,/output limit/);
  assert.equal(result.steps.reduce((n,s)=>n+s.agent.toolCalls,0),1);
});
