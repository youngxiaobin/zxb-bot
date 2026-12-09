import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  TOOL_DELEGATE,
  TOOL_LIST,
  TOOL_READ,
  TOOL_WRITE,
  ToolCatalogEntrySchema,
  ToolCatalogSchema,
} from "@pa/contracts";
import {
  boundToolCatalog,
  liveModelTools,
  lookupBoundTool,
  toolsBoundToModel,
} from "@pa/runtime";
import { bootGateway, summary } from "../helpers.js";

const secret = "sk-test-LEAK-PROBE-9f3a";

test("catalog is a projection of the tools bound to the live model", () => {
  const bound = toolsBoundToModel();
  const live = liveModelTools();
  assert.equal(live.length, bound.length);
  for (let index = 0; index < bound.length; index += 1) {
    assert.equal(live[index], bound[index]);
  }
  const catalog = boundToolCatalog();
  assert.deepEqual(
    catalog.map((entry) => entry.name),
    live.map((tool) => tool.name),
  );
  assert.deepEqual(
    catalog.map((entry) => entry.description),
    live.map((tool) => tool.description),
  );
  for (const tool of live) {
    const entry = catalog.find((item) => item.name === tool.name);
    assert.ok(entry);
    assert.equal(entry.effect, tool.metadata?.effect);
    assert.equal(entry.requiresApproval, tool.metadata?.requiresApproval);
  }
  assert.deepEqual(
    catalog.map((entry) => ({
      name: entry.name,
      effect: entry.effect,
      requiresApproval: entry.requiresApproval,
    })),
    [
      { name: TOOL_LIST, effect: "read", requiresApproval: false },
      { name: TOOL_READ, effect: "read", requiresApproval: false },
      { name: TOOL_DELEGATE, effect: "read", requiresApproval: false },
      { name: TOOL_WRITE, effect: "write", requiresApproval: true },
    ],
  );
  assert.match(catalog[0]?.description ?? "", /只读资料/);
  assert.match(catalog[1]?.description ?? "", /路径穿越/);
  assert.match(catalog[2]?.description ?? "", /只读专员/);
  assert.match(catalog[3]?.description ?? "", /人工批准/);
  assert.equal(lookupBoundTool(TOOL_READ)?.effect, "read");
  assert.equal(lookupBoundTool("shell"), null);
  assert.equal(lookupBoundTool("list_fixtures "), null);
  assert.equal(lookupBoundTool(""), null);

  const liveSource = fs.readFileSync("packages/runtime/src/live.ts", "utf8");
  assert.equal([...liveSource.matchAll(/bindTools\(/g)].length, 1);
  assert.match(liveSource, /bindTools\(liveModelTools\(\)\)/);
  const catalogSource = fs.readFileSync(
    "packages/runtime/src/catalog.ts",
    "utf8",
  );
  assert.doesNotMatch(
    catalogSource,
    /["']list_fixtures["']|["']read_fixture["']|["']write_demo_note["']|["']delegate_specialists["']/,
  );
  for (const relative of [
    "packages/runtime/src/engine.ts",
    "packages/runtime/src/live.ts",
    "apps/gateway/src/server.ts",
    "apps/desktop/src/renderer/App.tsx",
    "apps/mobile/src/SettingsSheet.tsx",
  ]) {
    const source = fs.readFileSync(relative, "utf8");
    assert.doesNotMatch(
      source,
      /["']list_fixtures["']|["']read_fixture["']|["']write_demo_note["']|["']delegate_specialists["']/,
      relative,
    );
  }
  assert.match(
    fs.readFileSync("packages/runtime/src/engine.ts", "utf8"),
    /lookupBoundTool\(call\.name\)/,
  );
  assert.equal(nameLiteralCount(path.resolve("packages")), 4);
  assert.equal(nameLiteralCount(path.resolve("apps")), 0);
});

test("tool catalog matches the bound tools and rejects unknown names", async () => {
  const ctx = await bootGateway();
  try {
    const before = await summary(ctx.gateway.baseUrl);
    const anonymous = await fetch(`${ctx.gateway.baseUrl}/v1/tools`);
    assert.equal(anonymous.status, 401);

    const token = await deviceToken(ctx.gateway.baseUrl);
    const headers = { authorization: `Bearer ${token}` };
    const listed = await fetch(`${ctx.gateway.baseUrl}/v1/tools`, { headers });
    assert.equal(listed.status, 200);
    const body = ToolCatalogSchema.parse(await listed.json());
    assert.deepEqual(body.tools, boundToolCatalog());
    assert.equal(JSON.stringify(body).includes(secret), false);

    const write = await fetch(
      `${ctx.gateway.baseUrl}/v1/tools?name=${TOOL_WRITE}`,
      { headers },
    );
    assert.equal(write.status, 200);
    assert.deepEqual(
      ToolCatalogEntrySchema.parse(await write.json()),
      body.tools.find((entry) => entry.name === TOOL_WRITE),
    );

    const unknown = await fetch(`${ctx.gateway.baseUrl}/v1/tools?name=shell`, {
      headers,
    });
    assert.equal(unknown.status, 404);
    const unknownBody = (await unknown.json()) as {
      error?: { code?: string; message?: string };
    };
    assert.equal(unknownBody.error?.code, "NOT_FOUND");
    assert.equal(unknownBody.error?.message?.includes("shell"), false);

    const malformed = await fetch(
      `${ctx.gateway.baseUrl}/v1/tools?name=${encodeURIComponent("../notes")}`,
      { headers },
    );
    assert.equal(malformed.status, 400);
    const empty = await fetch(`${ctx.gateway.baseUrl}/v1/tools?name=`, {
      headers,
    });
    assert.equal(empty.status, 400);
    const duplicate = await fetch(
      `${ctx.gateway.baseUrl}/v1/tools?name=${TOOL_LIST}&name=shell`,
      { headers },
    );
    assert.equal(duplicate.status, 400);

    const posted = await fetch(`${ctx.gateway.baseUrl}/v1/tools`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ name: "shell", command: "id" }),
    });
    assert.equal(posted.status, 404);

    const client = await ctx.pair("catalog");
    assert.deepEqual(await client.listTools(), body);
    const read = await client.getTool(TOOL_READ);
    assert.equal(read.effect, "read");
    assert.equal(read.requiresApproval, false);
    await assert.rejects(
      () => client.getTool("shell"),
      (error: { code?: string }) => error.code === "NOT_FOUND",
    );
    await assert.rejects(
      () => client.getTool("Not A Tool"),
      (error: { code?: string }) => error.code === "MALFORMED",
    );

    const after = await summary(ctx.gateway.baseUrl);
    assert.equal(after.effects, before.effects);
    assert.deepEqual(after.tools, before.tools);
    assert.equal(JSON.stringify(after).includes(secret), false);
    assert.equal(JSON.stringify(after).includes(token), false);
  } finally {
    await ctx.cleanup();
  }
});

async function deviceToken(baseUrl: string): Promise<string> {
  const minted = await fetch(`${baseUrl}/v1/pairing/mint`, { method: "POST" });
  const code = (await minted.json()) as { code: string };
  const redeemed = await fetch(`${baseUrl}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code: code.code,
      deviceLabel: "目录",
      kind: "test",
    }),
  });
  const body = (await redeemed.json()) as { token?: string };
  if (!body.token) throw new Error("配对没有返回设备令牌。");
  return body.token;
}

function nameLiteralCount(directory: string): number {
  let count = 0;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      count += nameLiteralCount(full);
      continue;
    }
    if (!entry.name.endsWith(".ts") && !entry.name.endsWith(".tsx")) continue;
    const source = fs.readFileSync(full, "utf8");
    for (const literal of [
      '"list_fixtures"',
      '"read_fixture"',
      '"write_demo_note"',
      '"delegate_specialists"',
    ]) {
      count += source.split(literal).length - 1;
    }
  }
  return count;
}
