import type { AssistantMessage, Model, ToolCall } from "./agent.ts";

export function createChatModel(config: { baseUrl: string; model: string; apiKey?: string }): Model {
  const endpoint = new URL(config.baseUrl);
  if (
    !["https:", "http:"].includes(endpoint.protocol) ||
    endpoint.username || endpoint.password || endpoint.search || endpoint.hash
  ) {
    throw new Error("AGENT_BASE_URL must be an HTTP(S) API base URL without credentials, query, or fragment.");
  }
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, "")}/chat/completions`;

  const headers = new Headers({ "Content-Type": "application/json" });
  if (config.apiKey) headers.set("Authorization", `Bearer ${config.apiKey}`);

  return async (messages, tools) => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: config.model, messages, tools, stream: false }),
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) throw new Error(`The model API returned HTTP ${response.status}.`);

    const payload: unknown = await response.json();
    return parseAssistant(payload);
  };
}

function parseAssistant(payload: unknown): AssistantMessage {
  const choices = isRecord(payload) ? payload.choices : undefined;
  const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
  if (!isRecord(choice) || !isRecord(choice.message) || choice.message.role !== "assistant") {
    throw new Error("The model API response has no assistant message.");
  }

  const reason = choice.finish_reason;
  if (typeof reason === "string" && reason !== "stop" && reason !== "tool_calls") {
    throw new Error(`The model stopped with finish_reason ${JSON.stringify(reason)}.`);
  }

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

  const assistant: AssistantMessage = {
    role: "assistant",
    content: content ?? (typeof refusal === "string" ? refusal : null),
  };
  if (calls?.length) assistant.tool_calls = calls;
  return assistant;
}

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
