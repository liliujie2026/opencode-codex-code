// 命令行入口负责解析参数、选择模型并输出 Agent 的运行结果。

import { runAgent, type Model } from "./agent.ts";
import { createChatModel } from "./chat-model.ts";
import type { ReadFileResult } from "./read-file.ts";

/** 离线演示模拟两轮模型应答，走完一次真实的工具调用。 */
const demoModel: Model = async (messages) => {
  const last = messages.at(-1);
  // 第一轮收到用户问题时，模拟模型请求读取 package.json。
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

  // 第二轮用调用 ID 确认结果属于演示发出的请求，再从结果中取出真实文件内容。
  if (last?.role !== "tool" || last.tool_call_id !== "demo-read") {
    throw new Error("The demo expected the result of its read_file call.");
  }
  const result = JSON.parse(last.content) as ReadFileResult;
  if ("error" in result) throw new Error(`The demo could not read package.json. ${result.error}`);
  return { role: "assistant", content: `离线演示读取了 ${result.path}\n${result.text.trimEnd()}` };
};

/** 从环境变量读取模型端点、模型 ID 和可选的认证凭证。 */
function configuredModel(): Model {
  const baseUrl = process.env.AGENT_BASE_URL?.trim();
  const model = process.env.AGENT_MODEL?.trim();
  if (!baseUrl || !model) throw new Error("Set AGENT_BASE_URL and AGENT_MODEL to use a model endpoint.");
  return createChatModel({ baseUrl, model, apiKey: process.env.AGENT_API_KEY?.trim() });
}

/** 将命令行参数转换为任务输入，运行 Agent 并显示最终回答。 */
async function main(args: string[]) {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    console.log('用法\n  bun run agent --demo\n  bun run agent "你的问题"');
    return;
  }

  // 演示模式使用固定问题，普通模式把命令行参数合并成用户提示。
  const demo = command === "--demo";
  if (demo && args.length !== 1) throw new Error("Use --demo without additional arguments.");
  const prompt = demo ? "Read package.json." : args.join(" ").trim();
  if (!prompt) throw new Error("Provide a prompt.");

  // 以终端当前目录作为工作区，工具日志写到标准错误流，回答写到标准输出。
  const answer = await runAgent({
    prompt,
    directory: process.cwd(),
    model: demo ? demoModel : configuredModel(),
    onToolCall: (call) => console.error("[tool]", JSON.stringify(call.function.name)),
  });
  console.log(answer);
}

// 跳过运行时和脚本路径，把剩余参数交给入口，失败时设置非零退出状态。
try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
