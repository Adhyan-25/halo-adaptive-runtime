// The local host passes only the current stage over private stdin.
import { createOllamaPiTransport } from "./ollama.mjs";
import { runAgentStage } from "./agent.mjs";

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 3000000) throw new Error();
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (body.candidates) {
    const signal = AbortSignal.timeout(12000);
    const eligible = [];
    for (let i=0; i<body.candidates.length && !signal.aborted; i+=4) {
      const batch = body.candidates.slice(i,i+4);
      const checks = await Promise.allSettled(batch.map(({modelId,expectedDigest}) =>
        createOllamaPiTransport({modelId,expectedDigest,signal})));
      checks.forEach((item,n)=>{
        if (item.status==="fulfilled" && (!body.vision || item.value.model.input.includes("image")))
          eligible.push(batch[n].modelId);
      });
    }
    process.stdout.write(JSON.stringify({eligible}));
  } else {
    const {modelId,expectedDigest,prompt,maxTokens,image,document} = body;
    const result = await runAgentStage({modelId,expectedDigest,prompt,maxTokens,image,document});
    process.stdout.write(JSON.stringify(result));
  }
} catch {
  process.stdout.write(JSON.stringify({status:"unavailable"}));
}
