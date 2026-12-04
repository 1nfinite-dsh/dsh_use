# 架构

## 两条使用路径

### A. OCS 自动答题

```text
学习通页面
  └─ OCS 用户脚本（Tampermonkey）
       └─ 题库配置：POST http://127.0.0.1:8789/answer
            └─ DSH 插件 ocs-answer-server
                 └─ ctx.llm.stream({ provider: 'deepseek-account', model: 'deepseek-flash' })
                      └─ DeepSeek
```

### B. MCP 工具

```text
MCP 客户端（DSH / Claude / Cursor）
  └─ stdio JSON-RPC
       └─ mcp/server.mjs
            ├─ 默认转发到 127.0.0.1:8789/answer
            └─ 或直连 OpenAI 兼容接口（OCS_LLM_BASE_URL）
```

## 为什么分两层

- **插件层**解决“谁来调用模型、用哪个账号”的问题。它跑在 DSH 进程里，直接拿 DSH 已登录的模型通道，不需要用户再申请 Key。
- **MCP 层**解决“别的客户端怎么用”的问题。它只依赖 Node，不强绑 DSH；没有 DSH 的人配一个 OpenAI 兼容接口即可。

## 协议

插件与 OCS 之间是普通 HTTP：

```http
POST /answer
Content-Type: application/json

{"title":"题干","options":"A. ...\nB. ...","type":"single"}
```

```json
{"question":"题干","answer":"B","model":"deepseek-flash","ms":850}
```

MCP 工具 `answer_question` 返回同样语义的文本结果。

## 缓存

- 插件层：内存 Map，最多 800 条，按 `type + title + options` 命中；
- 进程重启后缓存清空；
- 不写盘，不收集账号信息。

## 并发

插件对每个请求独立调用模型；OCS 自身是串行搜题。批量 MCP 调用按顺序执行，避免瞬时打满。

## 失败处理

- 模型报错：返回 HTTP 500 + `error`，OCS 会显示无答案；
- 端口被占用：插件在 DSH 日志里告警，`/health` 不可用；
- DSH 未启动：8789 无响应，OCS 提示题库不可用。

## 安全边界

- 只监听 `127.0.0.1`；
- 不读取学习通账号、Cookie、密码；
- 不包含绕过人脸识别、考试监控的功能；
- 题目会发送给当前登录的模型提供方，这一点和使用 DSH 聊天一致。
