/**
 * 接入兼容 Chat Completions 的模型服务。把历史消息和工具定义发给服务端，
 * 校验返回的 JSON，再交出 Agent 能消费的一条 assistant 消息。
 * Agent 收到工具调用后，会在本地执行并把结果带入下一次请求。
 */

import type { AssistantMessage, Model, ToolCall } from "./agent.ts";

/**
 * 根据同一组连接配置创建一个可反复调用的 Model 函数。
 *
 * @param config baseUrl 是服务的 API 基础地址，model 是服务识别的模型 ID，
 * apiKey 是可选的 Bearer 凭证。
 * @returns 接收对话历史和工具定义的异步函数，每次调用服务并获取一轮回复。
 * @throws 基础地址无效时立即抛出异常。请求或响应出错时，模型调用的 Promise 会被拒绝。
 */
export function createChatModel(config: { baseUrl: string; model: string; apiKey?: string }): Model {
  const endpoint = new URL(config.baseUrl);
  // 先校验 URL 的协议和组成，让配置错误在首次发送请求前暴露。
  // URL 用来定位 API，认证和模型参数分别由请求头与请求体承载。
  if (
    !["https:", "http:"].includes(endpoint.protocol) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash
  ) {
    throw new Error("AGENT_BASE_URL must be an HTTP(S) API base URL without credentials, query, or fragment.");
  }
  // 去掉基础路径末尾的斜杠，使 /v1 和 /v1/ 都能拼成 /v1/chat/completions。
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/chat/completions`;

  // 端点和请求头在创建适配器时构造一次，供每轮请求复用。
  // 提供 apiKey 时在 Authorization 中加上 Bearer 凭证，便于连接需要鉴权的服务。
  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.apiKey) headers.set("Authorization", `Bearer ${config.apiKey}`);

  return async (messages, tools) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      // messages 传递从任务开始到当前轮的完整历史，tools 描述模型可以请求的函数。
      // stream: false 让服务以一个完整的 JSON 响应交回本轮消息，供后续统一解析。
      body: JSON.stringify({ model: config.model, messages, tools, stream: false }),
      // 重定向会使本轮请求报错。超时信号会在 60 秒后中止仍在进行的请求。
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    // 先检查 HTTP 状态，再按正常回包的结构解析正文。
    if (!response.ok) throw new Error(`The model API returned HTTP ${response.status}.`);

    // JSON 能解析成任意值。unknown 表示响应的形状还未验证，parseAssistant 负责确认必需字段。
    const payload: unknown = await response.json();
    return parseAssistant(payload);
  };
}

/**
 * 从服务响应中提取 Agent 当前轮可用的消息。
 *
 * @param payload JSON 解析得到的外部值。
 * @returns 含有文本和可选工具调用的 AssistantMessage。
 * @throws 响应缺少有效消息、结束原因超出支持范围或工具调用字段无效时抛出异常。
 */
function parseAssistant(payload: unknown): AssistantMessage {
  // 服务响应使用 choices 数组承载候选。当前循环每轮消费一条消息，所以使用第一项。
  const choices = isRecord(payload) ? payload.choices : undefined;
  const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message) || choice.message.role !== "assistant") {
    throw new Error("The model API response has no assistant message.");
  }

  // stop 表示正常结束，tool_calls 表示这一轮交给 Agent 调用本地工具。
  // 服务返回其他字符串状态（如 length）时，按异常处理这轮回复。
  const reason = choice.finish_reason;
  if (typeof reason === "string" && reason !== "stop" && reason !== "tool_calls") {
    throw new Error(`The model stopped with finish_reason ${JSON.stringify(reason)}.`);
  }

  // 纯工具回复可以把 content 留空。正文存在时应为字符串，
  // 工具调用列表存在时应为数组，且每个元素都符合函数工具的协议。
  const { content, tool_calls: calls, refusal } = choice.message;
  if (content != null && typeof content !== "string") {
    throw new Error("The model API returned invalid assistant content.");
  }
  if (calls != null && (!Array.isArray(calls) || !calls.every(isToolCall))) {
    throw new Error("The model API returned invalid tool calls.");
  }
  // 服务声明需要执行工具时必须提供至少一个调用，Agent 才能继续并回传结果。
  if (reason === "tool_calls" && !calls?.length) {
    throw new Error("The model requested a tool step without providing a tool call.");
  }

  // content 为 null 或缺省时使用 refusal 字符串（如果有），让拒答可以作为普通文本输出。
  const assistant: AssistantMessage = {
    role: "assistant",
    content: content ?? (typeof refusal === "string" ? refusal : null),
  };
  // 将待执行的调用列表保存在 assistant 消息里，下一轮请求会连同历史再次发给模型。
  if (calls?.length) assistant.tool_calls = calls;
  return assistant;
}

/**
 * 在运行时确认工具调用是带 ID 和 function 对象的函数请求。
 * arguments 此时仍为协议传来的字符串，分派工具时再解析其中的 JSON。
 */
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

/**
 * 识别可以按属性名访问的对象。JSON 也能返回 null 和数组，这两种值在这里排除。
 * TypeScript 会根据这个类型守卫，允许后续校验逐项读取属性。
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
