# ocs-answer-mcp

MCP stdio server for OCS / 学习通 quiz answering.

## Backends

1. **DSH bridge** (default): `http://127.0.0.1:8789/answer`
2. **OpenAI-compatible**: set `OCS_LLM_BASE_URL`, `OCS_LLM_API_KEY`, `OCS_LLM_MODEL`

## Run

```bash
node server.mjs
```

The server speaks newline-delimited JSON-RPC on stdin/stdout; logs go to stderr.

## Tools

- `answer_question`
- `answer_batch`
- `backend_health`
- `get_ocs_config`
- `install_dsh_plugin`

## Environment

| Variable | Default |
| --- | --- |
| `OCS_BRIDGE_URL` | `http://127.0.0.1:8789/answer` |
| `OCS_LLM_BASE_URL` | empty |
| `OCS_LLM_API_KEY` | empty |
| `OCS_LLM_MODEL` | `deepseek-chat` |

## Client config

```json
{
  "mcpServers": {
    "ocs-answer": {
      "command": "node",
      "args": ["/absolute/path/to/mcp/server.mjs"]
    }
  }
}
```
