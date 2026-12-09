# API

所有命令都是 `POST /v1/commands`，带 `Authorization: Bearer <设备令牌>`。令牌不能放在查询字符串里。

```json
{
  "protocol": "pa.command.v1",
  "commandId": "uuid",
  "idempotencyKey": "uuid",
  "type": "message.submit",
  "payload": { "sessionId": "...", "text": "...", "providerMode": "demo" }
}
```

命令类型：

| type              | payload                                                 | 作用                                               |
| ----------------- | ------------------------------------------------------- | -------------------------------------------------- |
| `session.open`    | `{ title? }`                                            | 在当前设备的频道下打开会话                         |
| `session.resume`  | `{ sessionId }`                                         | 同一所有者显式授权当前设备阅读会话                 |
| `message.submit`  | `{ sessionId, text, providerMode }`                     | 创建一条根运行                                     |
| `approval.decide` | `{ approvalId, decision, expectedVersion, paramsHash }` | 批准或拒绝。相同决定重试是幂等的，相反决定返回 409 |
| `run.cancel`      | `{ runId }`                                             | 接受取消。不保证正在执行的工具立刻停止             |
| `device.revoke`   | `{ deviceId }`                                          | 吊销设备令牌                                       |
| `tool.register`   | 见下方声明式登记                                        | 为当前用户登记一个白名单工具                       |

读取：

- `GET /v1/tools`：当前设备令牌可见的只读工具目录。响应是 `{ tools: [...] }`，每一项有 `name`、`description`、`effect`（`read` 或 `write`）和 `requiresApproval`。内容来自运行时实际绑定给模型的工具（内置工具加上当前用户已登记的声明式工具），不是另一份名单。`GET /v1/tools?name=<工具名>` 返回一项；名字格式不对返回 400，格式正确但未绑定返回 404，并且不会把这个名字写进错误说明。这个接口不执行工具，也不接受登记。`POST /v1/tools` 仍然是 404。
- `GET /v1/snapshot`：当前设备可见的快照和水印游标。
- `GET /v1/events?cursor=`：游标之后的可见事件。畸形 400，超前 409，过期 410，身份不符 403。
- `GET /v1/health`：不含密钥。`providers.liveConfigured` 只是布尔值。
- `POST /v1/pairing/mint`：仅回环地址，返回一次性配对码。
- `POST /v1/pairing/redeem`：用配对码换设备令牌，令牌只返回一次。
- `GET /v1/ws`：先发 `{ "type": "hello", "protocol": "pa.ws.v1", "token" }`，再发 `{ "type": "subscribe", "cursor": null }`。

WebSocket 还发送 `ephemeral.preview`。它没有序号，断线重连不能靠它补历史。

测试钩子只在 `PA_TEST_HOOKS=1` 时存在，否则 404：

- `POST /v1/test/fault`，`name` 为 `clear`、`effect_succeed_then_crash_before_result`、`exit_after_approval_before_resume`、`skip_checkpoint_advance`、`delay_before_tool_effect`、`hold_before_effect`、`hold_after_effect`、`drop_response_once`、`delay_replay`。
- `POST /v1/test/release`
- `POST /v1/test/reload`
- `POST /v1/test/isolated-principal`
- `POST /v1/test/sign-cursor`
- `GET /v1/test/summary`，其中 `effects` 是实际写入次数。

演示文本前缀：`/budget-burn`、`/partial-fail`、`/slow-read`。其他文本走两名专员加一次审批写入。

声明式登记使用 `tool.register`。配置只有名称、说明、操作类型和该操作的参数说明，没有代码、脚本或命令字段。操作类型只允许 `list`（列目录）、`read`（读资料）和 `write`（写入）。`list` 的参数必须是空数组；`read` 只能有字符串参数 `name`；`write` 只能有字符串参数 `title` 和 `body`。说明文字可以自定，名字和类型不能变。效果和是否审批由操作类型决定：`list` 与 `read` 是只读且不审批，`write` 固定为写入且在真正写文件前走现有人工审批。调用时只把参数交给已经存在的列目录、读资料或演示写入实现。

```json
{
  "protocol": "pa.command.v1",
  "commandId": "cmd-register-1",
  "idempotencyKey": "idem-register-1",
  "type": "tool.register",
  "payload": {
    "name": "save_summary",
    "description": "把摘要写入 sandbox。",
    "operation": "write",
    "parameters": [
      { "name": "title", "type": "string", "description": "标题" },
      { "name": "body", "type": "string", "description": "正文" }
    ]
  }
}
```

名称必须匹配 `^[a-z][a-z0-9_]{0,63}$`，不能与内置工具或其他已登记工具重名。白名单以外的操作、对不上的参数、额外的代码或命令字段都会被拒绝。匿名请求仍是 401。同一幂等键重放返回原回执。登记保存在应用库的 `registered_tools`，按用户隔离；目录和实况模型绑定都读取这张表，再和内置工具对象一起投影。
