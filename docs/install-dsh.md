# 在 DSH 里安装答题插件

## 前置

- Windows / macOS / Linux 均可（本仓库主要在 Windows 验证）；
- 已安装并能正常登录 DSH；
- Node.js 18+（DSH 自带运行时也可以，但用系统 Node 最省事）。

## 步骤

1. 下载本仓库（或 `git clone`）。
2. 打开 DSH → **设置 → 插件 → 添加插件**。
3. 选择仓库里的 `plugin/` 目录。
4. 启用「OCS 答题服务」。
5. 检查：

```bash
curl http://127.0.0.1:8789/health
```

应返回：

```json
{"ok":true,"service":"ocs-answer-server","provider":"deepseek-account","model":"deepseek-flash"}
```

## 为什么是固定端口 8789

DSH 的 Web 端口每次启动可能变化，插件自己监听固定的 `127.0.0.1:8789`，OCS 的题库地址就不需要跟着改。

## 设置 OCS 题库

```json
[{"name":"DSH-AI","url":"http://127.0.0.1:8789/answer","method":"post","type":"GM_xmlhttpRequest","contentType":"json","responseType":"json","headers":{"Content-Type":"application/json"},"data":{"title":"${title}","options":"${options}","type":"${type}"},"handler":"return (res)=> [[res.question, res.answer]]"}]
```

粘贴位置：学习通课程页 → `OCS` → 通用 → 全局设置 → 题库配置 → 保存。

## 插件更新

插件是本地目录安装。更新时用新版本目录替换，然后在 DSH 插件页禁用再启用；必要时重启 DSH。

## 卸载

DSH → 设置 → 插件 → 删除「OCS 答题服务」；再删掉本仓库目录即可。
