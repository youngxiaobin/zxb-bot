import type { BaseMessageLike } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import type { DeclarativeTool } from "@pa/contracts";
import { liveModelTools } from "./catalog.js";

export let liveCompletionCount = 0;

export async function completeLive(input: {
  apiKey: string;
  baseUrl?: string;
  model: string;
  messages: BaseMessageLike[];
  timeoutMs: number;
  registered?: readonly DeclarativeTool[];
}) {
  if (!input.apiKey) {
    throw Object.assign(new Error("未配置实况模型"), {
      code: "PROVIDER_NOT_CONFIGURED",
    });
  }
  liveCompletionCount += 1;
  const model = new ChatOpenAI({
    model: input.model,
    apiKey: input.apiKey,
    timeout: input.timeoutMs,
    temperature: 0,
    configuration: input.baseUrl ? { baseURL: input.baseUrl } : undefined,
  });
  const bound = model.bindTools(liveModelTools(input.registered));
  const response = await bound.invoke(input.messages);
  const text =
    typeof response.content === "string"
      ? response.content
      : JSON.stringify(response.content);
  if (response.invalid_tool_calls?.length) {
    throw new Error("实况模型返回了无效的工具调用。");
  }
  const toolCalls = (response.tool_calls ?? []).map((call) => {
    if (!call.id) throw new Error("实况模型的工具调用缺少编号。");
    return { id: call.id, name: call.name, args: call.args };
  });
  return { message: response, text, toolCalls };
}
