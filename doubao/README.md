# 豆包桌面版后端

用本机已登录的 **豆包桌面版** 回答 OCS 题目，不需要 API Key。

> **重要：账号风控**
> 长时间开着调试端口、短时间连续提问，可能触发豆包风控导致账号被退出登录。
> 这个后端只建议做少量题目；整份作业/考试请优先用 DSH 模型后端或官方 API。
> 启动器不会强制杀正在运行的豆包；两次提问至少间隔 8~12 秒。

## 原理

豆包桌面版是 Chromium 内核。启动时加 `--remote-debugging-port=9222`，桥接程序通过 CDP：

1. 找到聊天页的 ProseMirror 输入框；
2. 写入题干 + 选项 + 答题要求；
3. 点击「发送」；
4. 轮询 `[data-testid="receive_message"]` 的最后一条回答，等 `data-streaming=false` 且文本稳定；
5. 按题型解析成 `A` / `ABD` / `对` / `填空内容`，返回给 OCS。

监听 `127.0.0.1:8790`，只在本机可用。

## 前置

- Windows；
- 豆包桌面版已安装并**已登录**；
- Node.js 18+（`node` 在 PATH 里）。

## 启动

双击 `start.vbs`（无窗口），或：

```powershell
powershell -ExecutionPolicy Bypass -File start.ps1
```

脚本会：

1. 检查 9222 是否可用；
2. 不可用就关掉豆包并用 `--remote-debugging-port=9222` 重启（登录状态保留）；
3. 启动 `doubao-bridge.mjs`（8790）。

日志：`start.log`。

## 配 OCS

把 `ocs-bank.json` 整行粘到 OCS → 通用 → 全局设置 → 题库配置：

```json
[{"name":"Doubao","url":"http://127.0.0.1:8790/","method":"post","type":"GM_xmlhttpRequest","contentType":"json","responseType":"json","headers":{"Content-Type":"application/json"},"data":{"title":"${title}","options":"${options}","type":"${type}"},"handler":"return (res)=> [[res.question, res.answer]]"}]
```

保存后显示「1 个可用题库」即可。

## 健康检查

```bash
curl http://127.0.0.1:8790/
```

```json
{"ok":true,"service":"doubao-bridge","cdp":true}
```

## 限制

- 豆包窗口必须保持打开且已登录；可以被其他窗口盖住，但不要退出；
- 豆包更新可能改变 DOM，需要更新 `doubao-bridge.mjs` 里的选择器；
- 一次只处理一道题（内部串行），大约 5~10 秒一题；
- 图片题、公式题不支持；
- 豆包回答带解释时，解析器只取字母/对错/填空内容，但仍可能被复杂排版误导。

## 可选兜底

设置环境变量后，豆包失败时会转给另一个 OCS 格式的接口：

```powershell
$env:DOUBAO_FALLBACK = 'http://127.0.0.1:8789/answer'
```

不设置则豆包失败直接返回错误。

## 端口

| 端口 | 用途 |
| --- | --- |
| 9222 | 豆包 Chromium 调试端口 |
| 8790 | 豆包桥 HTTP 接口 |
