/**
 * bun run agent 的入口。将终端参数和环境变量转换成 runAgent 的输入，
 * 并根据 --demo 选择离线模型或 HTTP 模型。这里也统一处理终端输出与退出状态。
 */

import { runAgent, type Model } from "./agent.ts";
import { createChatModel } from "./chat-model.ts";
import type { ReadFileResult } from "./read-file.ts";

/**
 * 离线模型根据历史里的最后一条消息决定如何应答。
 * 它先生成读文件请求，再使用 Agent 实际读回的内容生成最终文本。
 * 因为返回值遵守 Model 接口，演示可以经过与真实模型相同的工具执行流程。
 */
const demoModel: Model = async (messages) => {
  const last = messages.at(-1);
  // 第一轮的最后一条消息是 user。此时先让 Agent 读取 package.json。
  if (last?.role === "user") {
    return {
      role: "assistant",
      // 这一轮只发工具请求，回答正文等拿到文件内容后再生成。
      content: null,
      tool_calls: [{
        id: "demo-read",
        type: "function",
        // 用 JSON 字符串模拟服务返回的 arguments，让 Agent 走同一段参数解析逻辑。
        function: { name: "read_file", arguments: JSON.stringify({ path: "package.json" }) },
      }],
    };
  }

  // 再次收到请求时，最后一条消息应该是 Agent 写入的工具结果。
  // 核对 role 和 tool_call_id，确认它对应前一轮发出的 demo-read。
  if (last?.role !== "tool" || last.tool_call_id !== "demo-read") {
    throw new Error("The demo expected the result of its read_file call.");
  }
  // Agent 把 ReadFileResult 编码为 content 字符串。解析后用 error 字段区分失败和文件内容。
  const result = JSON.parse(last.content) as ReadFileResult;
  if ("error" in result) throw new Error(`The demo could not read package.json. ${result.error}`);
  return { role: "assistant", content: `离线演示读取了 ${result.path}\n${result.text.trimEnd()}` };
};

/**
 * 从进程环境变量获取普通模式需要的连接配置。
 * AGENT_BASE_URL 与 AGENT_MODEL 必填，AGENT_API_KEY 提供时用于生成认证请求头。
 *
 * @returns 配置完成的 HTTP 模型函数，Agent 每轮调用它获取模型回复。
 * @throws 基础地址或模型名称缺失时，提示调用者补齐配置。
 */
function configuredModel(): Model {
  // trim 清理复制配置时带入的空白，也让只含空白的必填项进入缺失分支。
  const baseUrl = process.env.AGENT_BASE_URL?.trim();
  const model = process.env.AGENT_MODEL?.trim();
  if (!baseUrl || !model) throw new Error("Set AGENT_BASE_URL and AGENT_MODEL to use a model endpoint.");
  return createChatModel({ baseUrl, model, apiKey: process.env.AGENT_API_KEY?.trim() });
}

/**
 * 解释命令行选项，并把普通问题或演示请求交给 Agent。
 *
 * @param args 排除运行时和入口脚本后的命令行参数。
 */
async function main(args: string[]) {
  const command = args[0];
  // 未提供参数或首项为帮助选项时，显示用法并正常返回。这个分支在读取模型配置前结束。
  if (command === undefined || command === "--help" || command === "-h") {
    console.log('用法\n  bun run agent --demo\n  bun run agent "你的问题"');
    return;
  }

  // --demo 使用固定任务，额外参数会被视为用法错误。
  // 普通模式把所有参数用空格拼成问题，去掉首尾空白后再检查是否有内容。
  const demo = command === "--demo";
  if (demo && args.length !== 1) throw new Error("Use --demo without additional arguments.");
  const prompt = demo ? "Read package.json." : args.join(" ").trim();
  if (!prompt) throw new Error("Provide a prompt.");

  const answer = await runAgent({
    prompt,
    // 工具相对路径从进程当前目录解析，因此启动位置决定本次读取的工作区。
    directory: process.cwd(),
    // 离线模式使用本地应答函数。普通模式才读取环境变量并构造 HTTP 模型。
    model: demo ? demoModel : configuredModel(),
    // 工具日志写到 stderr，便于脚本通过 stdout 单独接收最终回答。
    onToolCall: (call) => console.error("[tool]", JSON.stringify(call.function.name)),
  });
  console.log(answer);
}

// argv 的前两项是运行时与脚本路径，其余参数交给 main。
// 入口统一写出异常信息和退出码 1，终端或脚本可用它识别任务失败。
try {
  await main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
