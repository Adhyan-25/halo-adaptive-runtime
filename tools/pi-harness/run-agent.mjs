// The local host passes only the current stage over private stdin.
import { runAgentStage } from "./agent.mjs";

try {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 100000) throw new Error();
    chunks.push(chunk);
  }
  const {modelId,expectedDigest,prompt,maxTokens} = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const result = await runAgentStage({modelId,expectedDigest,prompt,maxTokens});
  process.stdout.write(JSON.stringify(result));
} catch {
  process.stdout.write(JSON.stringify({status:"unavailable"}));
}
