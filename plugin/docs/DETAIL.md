# OCS 答题服务

固定监听 `127.0.0.1:8789`，把 OCS 的题库请求转给当前 DSH 已登录的模型账号，不需要额外 API Key。

## 接口

`POST http://127.0.0.1:8789/answer`

```json
{ "title": "题干", "options": "A. ...\nB. ...", "type": "single" }
```

返回：

```json
{ "question": "题干", "answer": "B", "model": "deepseek-flash" }
```

`GET http://127.0.0.1:8789/health` 返回健康状态。

## 说明

- 固定端口，不随 DSH Web 端口变化；
- 使用 `deepseek-account` 提供方与 `deepseek-flash` 模型；
- 内存缓存 800 条，重复题目直接返回；
- 图片题、公式题不在支持范围内。
