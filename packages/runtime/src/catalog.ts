import { tool } from "@langchain/core/tools";
import {
  REGISTERED_TOOL_VERSION,
  TOOL_DELEGATE,
  TOOL_LIST,
  TOOL_LIST_VERSION,
  TOOL_READ,
  TOOL_READ_VERSION,
  TOOL_WRITE,
  TOOL_WRITE_VERSION,
  ToolCatalogEntrySchema,
  ToolCatalogSchema,
  type DeclarativeTool,
  type ToolCatalog,
  type ToolCatalogEntry,
  type ToolOperation,
} from "@pa/contracts";
import { z } from "zod";

type BoundOperation = ToolOperation | "delegate";

export type BoundToolBinding = {
  name: string;
  operation: BoundOperation;
  effect: "read" | "write";
  requiresApproval: boolean;
  version: string;
};

const DELEGATE_VERSION = "delegate.v1";

// 实况模型只绑定这一组对象，再加上由同一份声明式登记物化出来的工具。
// 目录读取它们的名称、说明和元数据，不调用工具函数。登记工具的函数也不执行操作。
const listTool = tool(async () => "listed-by-runtime", {
  name: TOOL_LIST,
  description: "列出只读资料文件名。实际读取由运行时账本执行。",
  schema: z.object({}).strict(),
  metadata: {
    effect: "read",
    requiresApproval: false,
    operation: "list",
    version: TOOL_LIST_VERSION,
  },
});

const readTool = tool(async ({ name }: { name: string }) => name, {
  name: TOOL_READ,
  description: "按文件名读取只读资料。禁止路径穿越。",
  schema: z.object({ name: z.string() }).strict(),
  metadata: {
    effect: "read",
    requiresApproval: false,
    operation: "read",
    version: TOOL_READ_VERSION,
  },
});

const delegateTool = tool(async ({ goal }: { goal: string }) => goal, {
  name: TOOL_DELEGATE,
  description:
    "请两名只读专员分别研究资料和整理提纲。专员不能再委托，也不能写入。",
  schema: z.object({ goal: z.string() }).strict(),
  metadata: {
    effect: "read",
    requiresApproval: false,
    operation: "delegate",
    version: DELEGATE_VERSION,
  },
});

const writeTool = tool(
  async ({ title, body }: { title: string; body: string }) =>
    `${title}\n${body}`,
  {
    name: TOOL_WRITE,
    description: "把摘要写入 sandbox。运行时会在真正写入前中断并等待人工批准。",
    schema: z.object({ title: z.string(), body: z.string() }).strict(),
    metadata: {
      effect: "write",
      requiresApproval: true,
      operation: "write",
      version: TOOL_WRITE_VERSION,
    },
  },
);

const builtinTools = [listTool, readTool, delegateTool, writeTool];

function materializeRegisteredTool(row: DeclarativeTool) {
  const shape: Record<string, z.ZodString> = {};
  for (const parameter of row.parameters) {
    shape[parameter.name] = z.string().describe(parameter.description);
  }
  const write = row.operation === "write";
  return tool(async () => "registered-by-runtime", {
    name: row.name,
    description: row.description,
    schema: z.object(shape).strict(),
    metadata: {
      effect: write ? "write" : "read",
      requiresApproval: write,
      operation: row.operation,
      version: REGISTERED_TOOL_VERSION,
    },
  });
}

export function toolsBoundToModel(registered: readonly DeclarativeTool[] = []) {
  return [...builtinTools, ...registered.map(materializeRegisteredTool)];
}

export function liveModelTools(registered: readonly DeclarativeTool[] = []) {
  return toolsBoundToModel(registered).slice();
}

export function boundToolCatalog(
  registered: readonly DeclarativeTool[] = [],
): ToolCatalog["tools"] {
  const tools = toolsBoundToModel(registered).map((item) =>
    ToolCatalogEntrySchema.parse({
      name: item.name,
      description: item.description,
      effect: item.metadata?.effect,
      requiresApproval: item.metadata?.requiresApproval,
    }),
  );
  return ToolCatalogSchema.parse({ tools }).tools;
}

export function lookupBoundTool(
  name: string,
  registered: readonly DeclarativeTool[] = [],
): ToolCatalogEntry | null {
  return (
    boundToolCatalog(registered).find((entry) => entry.name === name) ?? null
  );
}

export function lookupBoundBinding(
  name: string,
  registered: readonly DeclarativeTool[] = [],
): BoundToolBinding | null {
  const item = toolsBoundToModel(registered).find((tool) => tool.name === name);
  if (!item?.metadata) return null;
  const operation = item.metadata.operation;
  const version = item.metadata.version;
  const effect = item.metadata.effect;
  const requiresApproval = item.metadata.requiresApproval === true;
  if (
    operation !== "list" &&
    operation !== "read" &&
    operation !== "write" &&
    operation !== "delegate"
  ) {
    return null;
  }
  if (typeof version !== "string" || version.length === 0) return null;
  if (effect !== "read" && effect !== "write") return null;
  if (operation === "write") {
    if (effect !== "write" || !requiresApproval) return null;
  } else if (effect !== "read" || requiresApproval) {
    return null;
  }
  return {
    name: item.name,
    operation,
    effect,
    requiresApproval: operation === "write",
    version,
  };
}
