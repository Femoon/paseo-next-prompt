# Next Prompt 插件架构

## 运行边界

项目遵循 [Paseo 插件运行入口规范](https://paseo.sh/docs/reference/plugins.md#runtime-entries)。宿主负责加载和编译，无需单独构建前端。

```text
index.client.tsx       注册设置页和聊天页脚
index.server.ts        注册钩子、订阅、设置和清理
client/
  footer.tsx           草稿、订阅和回退界面
  ghost.js             Web 灰字、快捷键与展示回执
  feedback.js          等待动画和高亮
  android.ts           Android 适配
  settings.tsx         配置界面
  messages.ts          翻译
server/
  pipeline.ts          预测流程、并发与总时限
  watches.ts           订阅、取消、候选与采纳回执
  selection.ts         模型选择和推理等级
  turn.ts              历史采样、裁剪和候选过滤
  connections.ts       主机配置与网关确认
  direct.ts            Responses 和 Messages 直连
  predict.ts           Codex 和 OMP CLI
  log.ts               受类型约束的单行事件
shared/
  settings.ts          设置、默认值、RPC 与订阅协议
```

客户端运行在 Paseo 提供的 React / React Native 环境，不允许导入 Node 代码。服务端是独立的 Node 子进程。shared 只放两端通用的契约和普通值，边界也约束类型导入。测试辅助代码不应成为运行入口的依赖。

## 一次预测的生命周期

1. 聊天页脚按 Agent 订阅预测。普通草稿有内容时取消订阅。已有建议时保留订阅，清空草稿可以重新显示建议。
2. `agent.turn.after` 筛选正常完成的交互轮次。后台任务、子 Agent、无订阅、重复轮次或超过并发上限的请求会跳过。插件会再次检查活动轮次和待审批状态。
3. 服务端选择模型、推理等级和线路。直连只读取最近一页，必要时再读取开头一页。原始方式向前翻页。两条线路都按角色裁剪对话，具体限额见[数据访问与限制](../OVERVIEW.zh-CN.md#数据访问与限制)。
4. 直连在请求前检查主机配置和网关来源。网关变更确认保存在插件进程内。密钥仅用于服务端请求，不通过 RPC 暴露。直连失败后结束本次预测。
5. 服务端检查响应终态、过滤并去重，再向订阅者推送候选。只有用户采纳后，客户端才会写入草稿。新轮次、权限请求、相关配置变化或最后一个订阅撤销都会清除旧结果。

## 排查预测未展示

在 daemon 日志中按时间查找 `prediction.`，再按随机 `requestId` 关联同一次预测。每条事件占一行，不记录对话、候选正文、密钥或网关错误原文。

- `skipped` 记录跳过原因。`no_subscriber` 表示当时没有客户端订阅，无法仅凭这一项判断是否已有草稿。未占用并发名额的轮次只有跳过记录。
- 每个占用名额的任务写一条 `finished`，其中 `result` 为 suggest、no_prediction、filtered、empty、failed、skipped 或 aborted。按 `stage`、`reason` 和耗时定位问题。`failed` 还可记录受控的 `detail` 与 HTTP 状态码。统计实际模型请求应以 `request` 为分母。
- 同一任务有 15 秒总时限。超时和宿主取消都会中止支持取消的操作，释放名额并丢弃迟到结果。宿主不支持取消的调用可能稍后才结束。延迟创建的后台 Agent 在返回后直接归档。
- `candidates` 中的 `no_prediction` 表示模型明确放弃，`filtered` 表示没有候选通过过滤，`empty` 表示空输出。计数只覆盖达到候选上限前处理的非空行，重复项单独计数。
- 按临时 `subscriptionId` 区分客户端。`delivered` 只表示推送已离开插件进程，`received` 和 `shown` 分别为接收和展示回执。Web 浮层检查页面可见性和元素布局，Android 检查占位符写入，页脚回退使用界面提交。回执无法证明用户看见内容。订阅连接中不报离线，已连接时可能报告 `blocked_busy` 或 `blocked_draft`。清除前所有订阅都未上报展示才记录 `unshown`。
- 采纳率按去重的 `requestId` 计算。切换候选可能产生多条 `accepted`。按最后一次采纳的编号与下一轮请求比对，`sent` 可为 exact、extended、unmatched 或 unobserved。unobserved 表示无法核实，统计发送匹配率时应单列。多个客户端同时编辑时只能按 Agent 的最后一次采纳推断。

## 本地验证

执行 `npm test` 和 `npm run typecheck`。后者还会运行 Web 适配器的严格 JavaScript 检查。测试使用合成数据、本地 HTTP 服务和模拟 CLI。Windows 原生环境会跳过依赖 POSIX 可执行文件的 CLI 测试。

验证 Git 安装时，在干净副本执行清单中的 `npm ci --omit=dev --ignore-scripts`。开发依赖由本地类型检查和测试使用，运行时由 Paseo 提供宿主模块。详见 [Paseo 发布指南](https://paseo.sh/docs/plugins/publishing.md)。
