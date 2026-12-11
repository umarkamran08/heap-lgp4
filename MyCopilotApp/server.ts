import { createServer } from "node:http";
import { BuiltInAgent, CopilotRuntime } from "@copilotkit/runtime/v2";
import { createCopilotNodeListener } from "@copilotkit/runtime/v2/node";

const runtime = new CopilotRuntime({
  agents: {
    default: new BuiltInAgent({
      model: "openai:gpt-6-luna",
      prompt: "You are a helpful assistant for a React Native app.",
    }),
  },
});

const port = Number(process.env.PORT ?? 8200);

// HARNESS: probe logs (state in, events out)
const run0 = (BuiltInAgent.prototype as any).run;
(BuiltInAgent.prototype as any).run = function (input: any) {
  console.log("[probe] run state=" + JSON.stringify(input.state) + " last=" + JSON.stringify(input.messages?.at(-1)?.content));
  return run0.call(this, input);
};
const listener = (
  createCopilotNodeListener({
    runtime,
    basePath: "/api/copilotkit",
    cors: true,
  })
);
createServer((req, res) => {
  const w = res.write.bind(res) as any;
  (res as any).write = (c: any, ...a: any[]) => {
    const x = typeof c === "string" ? c : Buffer.from(c).toString();
    if (/STATE_|TOOL_CALL|TEXT_MESSAGE|RUN_/.test(x)) console.log("[probe] out " + x.slice(0, 900).trim());
    return w(c, ...a);
  };
  return (listener as any)(req, res);
}).listen(port, () => {
  console.log(
    `Copilot Runtime listening at http://localhost:${port}/api/copilotkit`,
  );
});
