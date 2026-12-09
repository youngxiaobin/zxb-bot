import { tool } from "@langchain/core/tools";
import {
  TOOL_DELEGATE,
  TOOL_LIST,
  TOOL_READ,
  TOOL_WRITE,
  ToolCatalogEntrySchema,
  ToolCatalogSchema,
  type ToolCatalog,
  type ToolCatalogEntry,
} from "@pa/contracts";
import { z } from "zod";

// 实况模型只绑定这一组对象。目录读取它们的名称、说明和元数据，不调用工具函数。
const listTool = tool(async () => "listed-by-runtime", {
  name: TOOL_LIST,
  description: "列出只读资料文件名。实际读取由运行时账本执行。",
  schema: z.object({}).strict(),
  metadata: { effect: "read", requiresApproval: false },
});

const readTool = tool(async ({ name }: { name: string }) => name, {
  name: TOOL_READ,
  description: "按文件名读取只读资料。禁止路径穿越。",
  schema: z.object({ name: z.string() }).strict(),
  metadata: { effect: "read", requiresApproval: false },
});

const delegateTool = tool(async ({ goal }: { goal: string }) => goal, {
  name: TOOL_DELEGATE,
  description:
    "请两名只读专员分别研究资料和整理提纲。专员不能再委托，也不能写入。",
  schema: z.object({ goal: z.string() }).strict(),
  metadata: { effect: "read", requiresApproval: false },
});

const writeTool = tool(
  async ({ title, body }: { title: string; body: string }) =>
    `${title}\n${body}`,
  {
    name: TOOL_WRITE,
    description: "把摘要写入 sandbox。运行时会在真正写入前中断并等待人工批准。",
    schema: z.object({ title: z.string(), body: z.string() }).strict(),
    metadata: { effect: "write", requiresApproval: true },
  },
);

const boundTools = [listTool, readTool, delegateTool, writeTool];

export function toolsBoundToModel() {
  return boundTools;
}

export function liveModelTools() {
  return boundTools.slice();
}

export function boundToolCatalog(): ToolCatalog["tools"] {
  const tools = toolsBoundToModel().map((item) =>
    ToolCatalogEntrySchema.parse({
      name: item.name,
      description: item.description,
      effect: item.metadata?.effect,
      requiresApproval: item.metadata?.requiresApproval,
    }),
  );
  return ToolCatalogSchema.parse({ tools }).tools;
}

export function lookupBoundTool(name: string): ToolCatalogEntry | null {
  return boundToolCatalog().find((entry) => entry.name === name) ?? null;
}
