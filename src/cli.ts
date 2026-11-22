import { runAgent, type Model } from "./agent.ts";
import { createChatModel } from "./chat-model.ts";
import type { ReadFileResult } from "./read-file.ts";

const demoModel: Model = async (messages) => {
  const last = messages.at(-1);
  if (last?.role === "user") {
    return {
      role: "assistant",
      content: null,
      tool_calls: [{
        id: "demo-read",
        type: "function",
        function: { name: "read_file", arguments: JSON.stringify({ path: "package.json" }) },
      }],
    };
  }

  if (last?.role !== "tool" || last.tool_call_id !== "demo-read") {
    throw new Error("The demo expected the result of its read_file call.");
  }
  const result = JSON.parse(last.content) as ReadFileResult;
  if ("error" in result) throw new Error(`The demo could not read package.json. ${result.error}`);
  return { role: "assistant", content: `离线演示读取了 ${result.path}\n${result.text.trimEnd()}` };
};

function configuredModel(): Model {
  const baseUrl = process.env.AGENT_BASE_URL?.trim();
  const model = process.env.AGENT_MODEL?.trim();
  if (!baseUrl || !model) throw new Error("Set AGENT_BASE_URL and AGENT_MODEL to use a model endpoint.");
  return createChatModel({ baseUrl, model, apiKey: process.env.AGENT_API_KEY?.trim() });
}

async function main(args: string[]) {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    console.log('用法\n  bun run agent --demo\n  bun run agent "你的问题"');
    return;
  }

  const demo = command === "--demo";
  if (demo && args.length !== 1) throw new Error("Use --demo without additional arguments.");
  const prompt = demo ? "Read package.json." : args.join(" ").trim();
  if (!prompt) throw new Error("Provide a prompt.");

  const answer = await runAgent({
    prompt,
    directory: process.cwd(),
    model: demo ? demoModel : configuredModel(),
    onToolCall: (call) => console.error("[tool]", JSON.stringify(call.function.name)),
  });
  console.log(answer);
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
