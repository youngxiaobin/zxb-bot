import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  PROTOCOL,
  REGISTERED_TOOL_VERSION,
  TOOL_LIST,
  TOOL_READ,
  TOOL_WRITE,
  ToolCatalogSchema,
  checkDeclarativeTool,
  declarativeRegistration,
  type ToolRegistration,
} from "@pa/contracts";
import { startGateway } from "@pa/gateway";
import { openAppDatabase } from "@pa/persistence";
import {
  boundToolCatalog,
  listFixtures,
  liveModelTools,
  lookupBoundBinding,
  toolsBoundToModel,
} from "@pa/runtime";
import type { PersonalAgentClient } from "@pa/sdk";
import { bootGateway, summary } from "../helpers.js";

const secret = "sk-test-LEAK-PROBE-9f3a";

test("declarative registration rejects anything outside the whitelist", async () => {
  const smuggled = checkDeclarativeTool({
    name: "list_weekly",
    description: "列出",
    operation: "list",
    parameters: [],
    command: "id",
  });
  assert.equal(smuggled.ok, false);
  if (!smuggled.ok) assert.equal(smuggled.reason, "code");

  const ctx = await bootGateway();
  try {
    const before = await summary(ctx.gateway.baseUrl);
    const anonymous = await postCommand(ctx.gateway.baseUrl, null, {
      name: "list_anon",
      description: "不应成功",
      operation: "list",
      parameters: [],
    });
    assert.equal(anonymous.status, 401);

    const client = await ctx.pair("register");
    const builtins = boundToolCatalog();
    const listed = await registerAndList(client, {
      name: "list_weekly",
      description: "列出只读资料文件名。",
      operation: "list",
    });
    assert.deepEqual(listed.tools.slice(0, 4), builtins);
    assert.equal(listed.tools[4]?.name, "list_weekly");
    assert.equal(listed.tools[4]?.effect, "read");
    assert.equal(listed.tools[4]?.requiresApproval, false);
    assert.equal(JSON.stringify(listed).includes(secret), false);

    const key = crypto.randomUUID();
    const replay = declarativeRegistration({
      name: "read_notes",
      description: "按文件名读取只读资料。",
      operation: "read",
    });
    const first = await client.registerTool(replay, key);
    const second = await client.registerTool(replay, key);
    assert.equal(first.replayed, false);
    assert.equal(second.replayed, true);
    const afterReplay = await client.listTools();
    assert.equal(
      afterReplay.tools.filter((tool) => tool.name === "read_notes").length,
      1,
    );

    const write = declarativeRegistration({
      name: "save_summary",
      description: "把摘要写入 sandbox，写入前需要人工批准。",
      operation: "write",
    });
    await client.registerTool(write);
    const catalog = await client.listTools();
    const saved = catalog.tools.find((tool) => tool.name === "save_summary");
    assert.equal(saved?.effect, "write");
    assert.equal(saved?.requiresApproval, true);
    const single = await client.getTool("save_summary");
    assert.equal(single.requiresApproval, true);

    const userId = client.getSnapshot().self?.userId;
    assert.ok(userId);
    const rows = ctx.gateway.store.listRegisteredTools(userId);
    assert.deepEqual(
      boundToolCatalog(rows).map((tool) => tool.name),
      liveModelTools(rows).map((tool) => tool.name),
    );
    assert.equal(toolsBoundToModel(rows)[0], liveModelTools(rows)[0]);
    assert.equal(lookupBoundBinding("list_weekly", rows)?.operation, "list");
    assert.equal(
      lookupBoundBinding("save_summary", rows)?.requiresApproval,
      true,
    );
    assert.equal(lookupBoundBinding("save_summary", rows)?.operation, "write");
    assert.equal(lookupBoundBinding(TOOL_WRITE, rows)?.requiresApproval, true);

    await expectRejected(
      client,
      {
        name: "run_shell",
        description: "不允许",
        operation: "shell",
        parameters: [],
      },
      "操作类型不在白名单里。",
    );
    await expectRejected(
      client,
      {
        name: "read_smuggle",
        description: "读取",
        operation: "read",
        parameters: [{ name: "command", type: "string", description: "id" }],
      },
      "声明式参数与这个操作不匹配。",
    );
    await expectRejected(
      client,
      declarativeRegistration({
        name: TOOL_WRITE,
        description: "试图覆盖内置写入。",
        operation: "write",
      }),
      "这个名字不能登记。",
      "TOOL_NAME_TAKEN",
    );
    await expectRejected(
      client,
      declarativeRegistration({
        name: "list_weekly",
        description: "重复登记。",
        operation: "list",
      }),
      "这个名字不能登记。",
      "TOOL_NAME_TAKEN",
    );

    const malformed = await postCommand(
      ctx.gateway.baseUrl,
      await tokenOf(client),
      {
        name: "Not A Tool",
        description: "坏名字",
        operation: "list",
        parameters: [],
      },
    );
    assert.equal(malformed.status, 400);
    assert.equal(jsonText(malformed.body).includes("Not A Tool"), false);

    const coded = await postCommand(
      ctx.gateway.baseUrl,
      await tokenOf(client),
      {
        name: "list_code",
        description: "带命令",
        operation: "list",
        parameters: [],
        command: "id",
      },
    );
    assert.equal(coded.status, 400);
    const codedText = jsonText(coded.body);
    assert.equal(codedText.includes("id"), false);
    assert.equal(codedText.includes("command"), false);

    const posted = await fetch(`${ctx.gateway.baseUrl}/v1/tools`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await tokenOf(client)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        declarativeRegistration({
          name: "list_via_catalog",
          description: "目录接口不能登记。",
          operation: "list",
        }),
      ),
    });
    assert.equal(posted.status, 404);

    const isolatedResponse = await fetch(
      `${ctx.gateway.baseUrl}/v1/test/isolated-principal`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: "另一位" }),
      },
    );
    assert.equal(isolatedResponse.status, 200);
    const isolated = (await isolatedResponse.json()) as { token?: string };
    assert.equal(typeof isolated.token, "string");
    const isolatedList = await fetch(`${ctx.gateway.baseUrl}/v1/tools`, {
      headers: { authorization: `Bearer ${isolated.token}` },
    });
    const isolatedCatalog = ToolCatalogSchema.parse(await isolatedList.json());
    assert.deepEqual(isolatedCatalog.tools, builtins);
    assert.equal(
      isolatedCatalog.tools.some((tool) => tool.name === "list_weekly"),
      false,
    );

    const finalCatalog = await client.listTools();
    assert.equal(
      finalCatalog.tools.some((tool) => tool.name === "list_via_catalog"),
      false,
    );
    assert.equal(
      finalCatalog.tools.some((tool) => tool.name === "run_shell"),
      false,
    );
    for (const name of [TOOL_LIST, TOOL_READ, TOOL_WRITE]) {
      const entry = finalCatalog.tools.find((tool) => tool.name === name);
      const builtin = builtins.find((tool) => tool.name === name);
      assert.deepEqual(entry, builtin);
    }
    const after = await summary(ctx.gateway.baseUrl);
    assert.equal(after.effects, before.effects);
    assert.deepEqual(after.tools, before.tools);
    assert.equal(JSON.stringify(after).includes(secret), false);
  } finally {
    await ctx.cleanup();
  }
});

test("registered tools use the existing list, read, and approved write", async () => {
  const ctx = await bootGateway();
  try {
    const client = await ctx.pair("execute");
    await client.registerTool(
      declarativeRegistration({
        name: "list_weekly",
        description: "列出只读资料文件名。",
        operation: "list",
      }),
    );
    await client.registerTool(
      declarativeRegistration({
        name: "read_notes",
        description: "按文件名读取只读资料。",
        operation: "read",
      }),
    );
    await client.registerTool(
      declarativeRegistration({
        name: "save_summary",
        description: "把摘要写入 sandbox，写入前需要人工批准。",
        operation: "write",
      }),
    );

    const readRun = await submitWithoutKick(ctx, client, "请读取");
    const listed = await ctx.gateway.runtime.dispatchBoundCall(readRun.runId, {
      name: "list_weekly",
      args: { command: "id" },
    });
    assert.equal(listed.paused, false);
    assert.deepEqual(listed.result, {
      files: listFixtures(ctx.gateway.config.fixturesDir),
    });
    const read = await ctx.gateway.runtime.dispatchBoundCall(readRun.runId, {
      name: "read_notes",
      args: { name: "weekly-notes.md", command: "id" },
    });
    assert.equal(read.paused, false);
    assert.equal(
      JSON.stringify(read.result).includes("SENTINEL_WEEKLY_7F3A"),
      true,
    );
    const rejected = await ctx.gateway.runtime.dispatchBoundCall(
      readRun.runId,
      {
        name: "read_notes",
        args: { name: "../notes", command: "id" },
      },
    );
    assert.equal(rejected.paused, false);
    assert.equal(JSON.stringify(rejected.result).includes("id"), false);
    const ledger = ctx.gateway.store.db
      .prepare(
        "SELECT tool_name, side_effect FROM tool_calls WHERE root_run_id=? ORDER BY created_at",
      )
      .all(readRun.runId) as Array<{ tool_name: string; side_effect: number }>;
    assert.deepEqual(
      ledger.map((row) => row.tool_name),
      ["list_weekly", "read_notes", "read_notes"],
    );
    assert.equal(
      ledger.every((row) => row.side_effect === 0),
      true,
    );
    assert.equal((await summary(ctx.gateway.baseUrl)).effects, 0);

    const sentinel = "登记写入的正文哨兵";
    const writeRun = await submitWithoutKick(ctx, client, "请写入");
    const paused = await ctx.gateway.runtime.dispatchBoundCall(writeRun.runId, {
      name: "save_summary",
      args: { title: "摘要", body: sentinel, command: "id" },
    });
    assert.equal(paused.paused, true);
    assert.equal((await summary(ctx.gateway.baseUrl)).effects, 0);
    await client.resync();
    const approval = client
      .getSnapshot()
      .approvals.find((item) => item.toolName === "save_summary");
    assert.ok(approval);
    assert.equal(approval.status, "pending");
    assert.equal(approval.toolVersion, REGISTERED_TOOL_VERSION);
    assert.deepEqual(approval.params, { title: "摘要", body: sentinel });
    await client.decide({
      approvalId: approval.id,
      decision: "approve",
      expectedVersion: approval.version,
      paramsHash: approval.paramsHash,
    });
    const written = await summary(ctx.gateway.baseUrl);
    assert.equal(written.effects, 1);
    const file = fs.readFileSync(
      path.join(ctx.dir, "sandbox", "notes", `${writeRun.runId}.md`),
      "utf8",
    );
    assert.equal(file, sentinel);

    const rejectRun = await submitWithoutKick(ctx, client, "请拒绝");
    await ctx.gateway.runtime.dispatchBoundCall(rejectRun.runId, {
      name: "save_summary",
      args: { title: "不要", body: "不应落盘" },
    });
    await client.resync();
    const pending = client
      .getSnapshot()
      .approvals.find(
        (item) => item.toolName === "save_summary" && item.status === "pending",
      );
    assert.ok(pending);
    await client.decide({
      approvalId: pending.id,
      decision: "reject",
      expectedVersion: pending.version,
      paramsHash: pending.paramsHash,
    });
    assert.equal((await summary(ctx.gateway.baseUrl)).effects, 1);
    assert.equal(
      fs.existsSync(
        path.join(ctx.dir, "sandbox", "notes", `${rejectRun.runId}.md`),
      ),
      false,
    );
  } finally {
    await ctx.cleanup();
  }
});

test("registered tools stay in sqlite across restart and additive migration", async () => {
  const ctx = await bootGateway();
  const dir = ctx.dir;
  let stopped = false;
  try {
    const client = await ctx.pair("persist");
    await client.registerTool(
      declarativeRegistration({
        name: "list_kept",
        description: "重启后仍在目录里。",
        operation: "list",
      }),
    );
    await client.disconnect();
    const config = ctx.gateway.config;
    await ctx.gateway.stop();
    stopped = true;

    const again = await startGateway({ ...config, port: 0, dataDir: dir });
    try {
      const catalog = await catalogFor(again.baseUrl);
      assert.equal(
        catalog.tools.some((tool) => tool.name === "list_kept"),
        true,
      );
      assert.equal(
        catalog.tools.find((tool) => tool.name === "list_kept")?.effect,
        "read",
      );
    } finally {
      await again.stop();
    }

    const db = openAppDatabase(path.join(dir, "app.sqlite"));
    db.exec(
      "DROP TABLE registered_tools; DELETE FROM schema_migrations WHERE version=2;",
    );
    db.close();
    const upgraded = await startGateway({ ...config, port: 0, dataDir: dir });
    try {
      const empty = await catalogFor(upgraded.baseUrl);
      assert.equal(
        empty.tools.some((tool) => tool.name === "list_kept"),
        false,
      );
      const token = await deviceToken(upgraded.baseUrl);
      const registered = await postCommand(upgraded.baseUrl, token, {
        ...declarativeRegistration({
          name: "list_kept",
          description: "迁移后可以再登记。",
          operation: "list",
        }),
      });
      assert.equal(registered.status, 200);
      const restored = await catalogFor(upgraded.baseUrl, token);
      assert.equal(
        restored.tools.some((tool) => tool.name === "list_kept"),
        true,
      );
    } finally {
      await upgraded.stop();
    }
  } finally {
    if (!stopped) await ctx.gateway.stop();
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
});

async function registerAndList(
  client: PersonalAgentClient,
  input: Parameters<typeof declarativeRegistration>[0],
) {
  await client.registerTool(declarativeRegistration(input));
  return client.listTools();
}

async function expectRejected(
  client: PersonalAgentClient,
  payload: ToolRegistration,
  message: string,
  code = "MALFORMED",
) {
  await assert.rejects(
    () => client.registerTool(payload),
    (error: { code?: string; message?: string }) => {
      assert.equal(error.code, code);
      assert.equal(error.message, message);
      assert.equal(error.message?.includes("id"), false);
      assert.equal(error.message?.includes("shell"), false);
      assert.equal(error.message?.includes("command"), false);
      return true;
    },
  );
}

async function submitWithoutKick(
  ctx: Awaited<ReturnType<typeof bootGateway>>,
  client: PersonalAgentClient,
  text: string,
) {
  const opened = await client.openSession("登记测试");
  const sessionId = String((opened.result as { sessionId: string }).sessionId);
  await client.resync();
  const snap = client.getSnapshot();
  const session = snap.sessions.find((item) => item.id === sessionId);
  if (!snap.self || !session) throw new Error("缺少会话身份");
  const outcome = ctx.gateway.store.handleCommand(
    {
      userId: snap.self.userId,
      deviceId: snap.self.deviceId,
      channelId: session.channelId,
      kind: "test",
    },
    {
      protocol: PROTOCOL,
      commandId: crypto.randomUUID(),
      idempotencyKey: crypto.randomUUID(),
      type: "message.submit",
      payload: { sessionId, text, providerMode: "demo" },
    },
    {
      toolBudget: ctx.gateway.config.toolBudget,
      maxModelSteps: ctx.gateway.config.maxModelSteps,
      executionBudgetMs: ctx.gateway.config.executionBudgetMs,
      approvalTtlMs: ctx.gateway.config.approvalTtlMs,
    },
  );
  return {
    sessionId,
    runId: String((outcome.body as { runId: string }).runId),
  };
}

async function tokenOf(client: PersonalAgentClient): Promise<string> {
  const stored = await (
    client as unknown as {
      options: {
        credentials: { load: () => Promise<{ token?: string } | null> };
      };
    }
  ).options.credentials.load();
  if (!stored?.token) throw new Error("缺少设备令牌");
  return stored.token;
}

async function deviceToken(baseUrl: string): Promise<string> {
  const minted = await fetch(`${baseUrl}/v1/pairing/mint`, { method: "POST" });
  const code = (await minted.json()) as { code: string };
  const redeemed = await fetch(`${baseUrl}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: code.code,
      deviceLabel: "登记",
      kind: "test",
    }),
  });
  const body = (await redeemed.json()) as { token?: string };
  if (!body.token) throw new Error("配对没有返回设备令牌。");
  return body.token;
}

async function catalogFor(baseUrl: string, token = "") {
  const bearer = token || (await deviceToken(baseUrl));
  const response = await fetch(`${baseUrl}/v1/tools`, {
    headers: { authorization: `Bearer ${bearer}` },
  });
  assert.equal(response.status, 200);
  return ToolCatalogSchema.parse(await response.json());
}

async function postCommand(
  baseUrl: string,
  token: string | null,
  payload: Record<string, unknown>,
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  const idempotencyKey = crypto.randomUUID();
  const response = await fetch(`${baseUrl}/v1/commands`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      protocol: PROTOCOL,
      commandId: idempotencyKey,
      idempotencyKey,
      type: "tool.register",
      payload,
    }),
  });
  return { status: response.status, body: await response.json() };
}

function jsonText(body: unknown): string {
  return JSON.stringify(body);
}
