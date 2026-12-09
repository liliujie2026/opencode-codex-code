// 将 Agent 的模型请求封装成一次 Chat Completions HTTP 调用。

import type { AssistantMessage, Model, ToolCall } from "./agent.ts";

/** 根据端点、模型 ID 和可选的 API Key 创建模型适配器。 */
export function createChatModel(config: { baseUrl: string; model: string; apiKey?: string }): Model {
  const endpoint = new URL(config.baseUrl);
  // 校验 HTTP(S) 基础地址，认证和请求参数分别通过请求头与 JSON 正文发送。
  if (
    !["https:", "http:"].includes(endpoint.protocol) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash
  ) {
    throw new Error("AGENT_BASE_URL must be an HTTP(S) API base URL without credentials, query, or fragment.");
  }
  // 保留基础地址已有的路径，例如 /v1，再拼接模型请求的接口路径。
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/chat/completions`;

  // 需要鉴权的服务通过 Authorization 请求头接收 Bearer 凭证。
  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.apiKey) headers.set("Authorization", `Bearer ${config.apiKey}`);

  return async (messages, tools) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      // 非流式请求会在一次响应中返回该轮的完整消息。
      body: JSON.stringify({ model: config.model, messages, tools, stream: false }),
      // 遇到重定向时直接报错，单次请求的超时设为 60 秒。
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`The model API returned HTTP ${response.status}.`);

    // 外部服务的 JSON 先作为 unknown 处理，通过字段校验后再交给 Agent。
    const payload: unknown = await response.json();
    return parseAssistant(payload);
  };
}

/** 读取第一个候选回复，验证模型结束原因并整理消息字段。 */
function parseAssistant(payload: unknown): AssistantMessage {
  const choices = isRecord(payload) ? payload.choices : undefined;
  const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message) || choice.message.role !== "assistant") {
    throw new Error("The model API response has no assistant message.");
  }

  // 服务明确给出字符串结束原因时，接收正常结束和工具调用两种情况。
  const reason = choice.finish_reason;
  if (typeof reason === "string" && reason !== "stop" && reason !== "tool_calls") {
    throw new Error(`The model stopped with finish_reason ${JSON.stringify(reason)}.`);
  }

  // 工具调用消息允许文本为 null。每个调用的 ID 和函数字段都按协议校验。
  const { content, tool_calls: calls, refusal } = choice.message;
  if (content != null && typeof content !== "string") {
    throw new Error("The model API returned invalid assistant content.");
  }
  if (calls != null && (!Array.isArray(calls) || !calls.every(isToolCall))) {
    throw new Error("The model API returned invalid tool calls.");
  }
  if (reason === "tool_calls" && !calls?.length) {
    throw new Error("The model requested a tool step without providing a tool call.");
  }

  // 文本缺失时回退到服务提供的拒答内容，让调用者可以看到拒答文字。
  const assistant: AssistantMessage = {
    role: "assistant",
    content: content ?? (typeof refusal === "string" ? refusal : null),
  };
  if (calls?.length) assistant.tool_calls = calls;
  return assistant;
}

/** 验证工具调用的标识、类型和函数字段，参数内容交给实际工具解析。 */
function isToolCall(input: unknown): input is ToolCall {
  if (!isRecord(input) || !isRecord(input.function)) return false;
  return (
    typeof input.id === "string" &&
    input.id.length > 0 &&
    input.type === "function" &&
    typeof input.function.name === "string" &&
    typeof input.function.arguments === "string"
  );
}

/** 先把外部值收窄为记录对象，再读取并验证其中的字段。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
