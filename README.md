# OCS 答题工具包 · ocs-answer-mcp

把「OCS 网课助手 + 大模型自动答题」整理成两件可复用的东西：

1. **DSH 插件**：在本机 `127.0.0.1:8789` 提供一个答题接口，直接使用 DSH 当前登录的 DeepSeek 账号，**不需要额外 API Key**；
2. **MCP 服务**：把这套答题能力暴露成 MCP 工具，任何支持 MCP 的客户端都能调用；没有 DSH 的人也可以接自己的 OpenAI 兼容接口。

> 适合自己刷课、做章节小测；不碰考试人脸识别，不收集账号密码。

## 它怎么工作

```text
学习通页面
   │  OCS 脚本读题
   ▼
OCS「题库配置」
   │  POST http://127.0.0.1:8789/answer
   ▼
DSH 插件「OCS 答题服务」
   │  ctx.llm.stream(...)
   ▼
DeepSeek 模型（DSH 当前账号）
```

也可以不用 OCS，直接让任意 MCP 客户端调用：

```text
Claude / Cursor / DSH / 其他 MCP 客户端
   │  tools/call answer_question
   ▼
ocs-answer-mcp（stdio）
   ├─ 默认：转发到 127.0.0.1:8789 的 DSH 插件
   └─ 或：转发到任意 OpenAI 兼容接口
```

## 快速开始（有 DSH）

### 1. 安装 DSH 插件

下载本仓库后，在 DSH 里：

1. **设置 → 插件 → 添加插件（Add plugin）**
2. 选择本仓库的 `plugin/` 目录
3. 启用「OCS 答题服务」
4. 浏览器打开 <http://127.0.0.1:8789/health>，看到 `"ok": true` 即成功

也可以用 MCP 工具自动复制插件：

```text
tools/call install_dsh_plugin
```

它会返回插件目录和后续步骤。

### 2. 配 OCS 题库

打开学习通课程页 → 左上角 `OCS` → 通用 → 全局设置 → 题库配置 → 粘贴：

```json
[{"name":"DSH-AI","url":"http://127.0.0.1:8789/answer","method":"post","type":"GM_xmlhttpRequest","contentType":"json","responseType":"json","headers":{"Content-Type":"application/json"},"data":{"title":"${title}","options":"${options}","type":"${type}"},"handler":"return (res)=> [[res.question, res.answer]]"}]
```

保存后显示「1 个可用题库」即可。

### 3. 刷课设置

- 视频倍速 `2x`（再高有被清进度的风险）
- 视频内题目 `忽略`
- 答案提交方式 `全部题目都搜到答案才提交`
- 题库缓存功能建议关闭（中继/插件自己有缓存）

## 准确率模式（推荐）

不想让模型“猜”，可以加一层 `accuracy/accuracy-gate.mjs`（8791）：

- 已验证题库直接命中；
- 否则把选项乱序问 3 遍模型，3 遍一致才填；
- Bing/百度/360 搜索交叉核对，冲突不填；
- 验证不过时，自动去浏览器里的豆包网页（`doubao-web/`，8792）问一次作为兜底；
- 配合 OCS「全部搜到才提交」不会乱交。

详见 [docs/accuracy.md](docs/accuracy.md)。实测 1~2 秒/题，只有验证通过才填。

## 可选后端：豆包桌面版（实验，注意风控）

如果你电脑上装了并登录了豆包，也可以让豆包答题；但**高频连续提问可能导致豆包账号被退出登录**，不建议整份作业/考试使用，优先用上面的 DSH 后端。

1. 打开 `doubao/`，双击 `start.vbs`；
2. 把 `doubao/ocs-bank.json` 粘到 OCS 题库配置；
3. 之后题目会发给 `127.0.0.1:8790`，由桥接程序驱动豆包回答。

细节、限制和排错见 [doubao/README.md](doubao/README.md)。

## 快速开始（只用 MCP，不装 DSH）

需要 Node.js 18+，以及一个 OpenAI 兼容接口（DeepSeek、硅基流动、通义、OneAPI、Ollama 都行）。

也可以直接用 GitHub 仓库运行（需要本机有 git）：

```bash
npx -y github:1nfinite-dsh/dsh_use
```

或者用 Windows 一键脚本：

```powershell
irm https://raw.githubusercontent.com/1nfinite-dsh/dsh_use/main/scripts/install.ps1 | iex
```

手动运行：

```bash
export OCS_LLM_BASE_URL=https://api.deepseek.com
export OCS_LLM_API_KEY=sk-xxxx
export OCS_LLM_MODEL=deepseek-chat
node mcp/server.mjs
```

客户端配置（Claude Desktop / Cursor / 其他）：

```json
{
  "mcpServers": {
    "ocs-answer": {
      "command": "node",
      "args": ["C:/path/to/ocs-toolkit/mcp/server.mjs"],
      "env": {
        "OCS_LLM_BASE_URL": "https://api.deepseek.com",
        "OCS_LLM_API_KEY": "sk-xxxx",
        "OCS_LLM_MODEL": "deepseek-chat"
      }
    }
  }
}
```

在 DSH 里加 MCP（`cordis.patch.yml`）：

```yaml
- insert:
    - id: mcp-ocs-answer
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: ocs-answer
        transport: stdio
        command: node
        args: ['C:\Users\你的用户名\.dsh\ocs-toolkit\mcp\server.mjs']
```

改完重启 DSH。

## MCP 工具

| 工具 | 作用 |
| --- | --- |
| `answer_question` | 回答一道题：题干、选项、题型 |
| `answer_batch` | 按顺序批量回答 |
| `backend_health` | 检查 DSH 桥 / OpenAI 接口是否可用 |
| `get_ocs_config` | 返回可直接粘贴的 OCS 题库配置 |
| `install_dsh_plugin` | 把插件复制到本机并给出安装步骤 |

## 环境变量

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `OCS_BRIDGE_URL` | `http://127.0.0.1:8789/answer` | DSH 插件地址 |
| `OCS_LLM_BASE_URL` | 空 | 设置后改走 OpenAI 兼容接口 |
| `OCS_LLM_API_KEY` | 空 | 对应接口的 Key |
| `OCS_LLM_MODEL` | `deepseek-chat` | 模型名 |

## 支持的题型

单选、多选、判断、填空。图片题、公式题、表格题不支持。

## 已知限制

- DSH 插件依赖 DSH 运行；DSH 关了，8789 就没了；
- 免费公开模型接口普遍有额度限制，不建议拿来做主力；
- 视频倍速过高可能被学习通风控清空进度；
- 模型会答错，遇到错题建议用中继的 `/fix` 或自己的题库纠正。

## 安装脚本（Windows）

```powershell
# 下载并解压到 %USERPROFILE%\.dsh\ocs-toolkit
irm https://raw.githubusercontent.com/1nfinite-dsh/dsh_use/main/scripts/install.ps1 | iex
```

脚本只做三件事：检查 Node、复制文件、打印 DSH 安装步骤；不会改系统设置。

## 目录结构

```text
.
├─ plugin/              DSH 答题插件（固定端口 8789）
├─ mcp/server.mjs       MCP stdio 服务
├─ accuracy/            准确率门禁（8789 → 8791）
├─ doubao-web/          浏览器豆包兜底（CDP 9333 → 8792）
├─ doubao/              豆包桌面版后端（CDP 驱动，8790）
├─ scripts/             安装脚本 + OCS 题库配置
├─ docs/                安装、架构、FAQ、准确率方案
└─ README.md
```

## 致谢与来源

- [OCS 网课助手](https://github.com/ocsjs/ocsjs)（MIT）——浏览器端刷课/答题脚本；
- [DeepSeek Harness](https://github.com/deepseek-ai) ——本插件的宿主与模型通道；
- 早期版本的本地中继来自第三方「OCS-AI答题包」，本仓库不再分发其中间件，只保留我们自己的插件与 MCP。

## 免责声明

仅供个人学习辅助与自动化研究。使用前请确认不违反你所在学校/平台的规定；因使用产生的课程进度、成绩、账号风险由使用者自行承担。

## License

MIT
