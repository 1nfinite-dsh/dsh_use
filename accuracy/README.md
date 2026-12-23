# 准确率门禁

`accuracy-gate.mjs` 监听 `127.0.0.1:8791`，只有通过验证的题目才返回答案。

## 启动

```bash
# 先确保 DSH 答题插件在 8789 运行
node accuracy/accuracy-gate.mjs
```

OCS 题库指向 `http://127.0.0.1:8791/answer`，或让 8787 中继的 `externalBank` 指向它。

## 页面 / 接口

| 地址 | 作用 |
| --- | --- |
| `GET /health` | 健康状态、投票次数、已验证题库大小 |
| `GET /debug` | 最近 100 次投票详情 |
| `GET /fix` | 人工添加已验证答案的网页 |
| `POST /fix` | `{title, type, answer}` 写入已验证题库 |
| `POST /answer` | OCS 格式答题接口 |

## 验证规则

1. 已验证题库命中 → 直接返回；
2. 模型选项乱序投票 `ACCURACY_PASSES` 次（默认 3），全部一致才算通过；
3. Bing/百度/360 搜索做交叉核对，冲突则不填；
4. 验证不过返回空答案，不猜测。

详见 [../docs/accuracy.md](../docs/accuracy.md)。

## 已验证题库

`verified-bank.json` 初始为空。你在 `/fix` 页面确认过的答案会写进去，建议定期备份。
