# OpenCode Coding Agent 学习项目

这是一个基于 OpenCode 源码的独立学习项目。每个阶段提供可运行的示例、固定版本的源码对照和验收方法。示例使用 TypeScript 和 Bun。

## 阶段 01 · 最小工具调用闭环

在学习工作区根目录打开 PowerShell，启动离线演示。

```powershell
cd .\opencode-codex-code
bun run agent --demo
```

终端会显示一次 `read_file` 调用，随后打印从当前目录读取的 `package.json`。离线模式用两段固定应答模拟模型，读文件和消息回传走同一套 Agent 逻辑。

首次用编辑器打开项目时，在示例目录运行 `bun install` 安装类型声明，再用 `bun check` 检查 TypeScript 源码。`tsconfig.json` 中的 `types` 会加载 Bun 和 Node.js 兼容 API 的声明。

```text
system + user
    → assistant(tool_calls)
    → tool(tool_call_id, content)
    → assistant(content)
```

[`runAgent`](src/agent.ts) 保存模型的 `assistant` 消息，把每个工具的结果或错误作为 `tool` 消息写回历史，用原来的调用 ID 对应结果。模型收到更新后的历史，继续请求工具或给出最终回答。一次运行最多发出六次模型请求。

[`read_file`](src/read-file.ts) 接受当前目录下的相对路径，每次读取一个最多 16 KiB 的 UTF-8 普通文件。路径检查会拒绝越界路径和符号链接，包括 Windows 目录联接。

### 自己仿写

1. 从 [`src/agent.ts`](src/agent.ts) 的 `messages` 和 `for` 循环开始，用两段固定应答模拟模型。第一轮给出工具调用，第二轮从最后一条 `tool` 消息提取结果。
2. 接上一个真正读磁盘的 `read_file`。修改练习项目里的示例文件后再运行，确认最终输出随文件内容变化，并核对 `tool_call_id` 与第一轮的 `id` 相同。
3. 把固定应答换成 [`src/chat-model.ts`](src/chat-model.ts) 的 HTTP 请求。保持 Agent 循环的输入和输出类型，观察同一组消息如何作为请求体发给模型。

### 接入模型

使用支持函数工具调用的 Chat Completions 兼容端点。`AGENT_BASE_URL` 填 API 基础地址，程序会追加 `/chat/completions`。以下命令在 PowerShell 7 中运行。

```powershell
$env:AGENT_BASE_URL = 'https://api.openai.com/v1'
$env:AGENT_MODEL = '<支持工具调用的模型 ID>'
$env:AGENT_API_KEY = Read-Host 'API key' -MaskInput
bun run agent "读取 package.json，告诉我 agent 脚本运行了什么。"
```

无需鉴权的本地端点可省略 `AGENT_API_KEY`。该模式会把提示词及工具读取的文本发送到配置的端点。

### 对照 OpenCode 源码

本阶段以官方 `dev` 的 `ee5fe34e136488a1839ac73bcca8321c51a31b75` 为基准。链接固定到这一提交，后续拉取上游后也可以复查。

| 关注点 | 示例 | 上游源码 |
| --- | --- | --- |
| 非交互命令如何接收问题并交给运行时 | [`src/cli.ts`](src/cli.ts) | [`cli/src/run/run.ts`](https://github.com/anomalyco/opencode/blob/ee5fe34e136488a1839ac73bcca8321c51a31b75/packages/cli/src/run/run.ts#L55-L144) |
| 会话如何推进下一轮，单步如何执行工具 | [`src/agent.ts`](src/agent.ts) | [`session/runner/llm.ts`](https://github.com/anomalyco/opencode/blob/ee5fe34e136488a1839ac73bcca8321c51a31b75/packages/core/src/session/runner/llm.ts#L216-L224)、[`session/runner/step.ts`](https://github.com/anomalyco/opencode/blob/ee5fe34e136488a1839ac73bcca8321c51a31b75/packages/core/src/session/runner/step.ts#L119-L165) |
| 供应商端点如何接入 Chat Completions 协议 | [`src/chat-model.ts`](src/chat-model.ts) | [`ai/src/protocols/openai-compatible-chat.ts`](https://github.com/anomalyco/opencode/blob/ee5fe34e136488a1839ac73bcca8321c51a31b75/packages/ai/src/protocols/openai-compatible-chat.ts#L5-L20) |
| 工具如何声明参数、授权并读取文件 | [`src/read-file.ts`](src/read-file.ts) | [`tool/plugin/read.ts`](https://github.com/anomalyco/opencode/blob/ee5fe34e136488a1839ac73bcca8321c51a31b75/packages/core/src/tool/plugin/read.ts#L21-L105) |

## 版本和学习路线

`main` 累积已验证的阶段。后续阶段从 `main` 开工作分支，验证后合入 `main`，并用 `vX.Y.Z` 格式的注解标签标记版本，例如 `v0.2.0`。第一阶段的代码可以按提交查看。

```powershell
git show ffe9fc0:src/agent.ts
git log --oneline --decorate
```

| 阶段 | 实现目标 | 验收方式 |
| --- | --- | --- |
| `stage-01` | 最小 Agent 循环和一个只读工具 | 离线演示走完两次模型请求与一次真实文件读取 |
| `stage-02` | 多轮会话与历史持久化 | 重启进程后按会话 ID 继续追问 |
| `stage-03` | 流式事件和取消 | 增量显示回答，取消时正确结束当轮状态 |
| `stage-04` | 文件搜索、编辑和补丁 | 从搜索结果定位代码，预览差异并在确认后应用 |
| `stage-05` | 命令执行、权限与隔离 | 验证授权、拒绝、超时与子进程清理路径 |
| `stage-06` | 模型适配、用量与上下文管理 | 切换供应商，长会话在预算内保留任务进度 |
| `stage-07` | 生产验收 | 回归覆盖并发、失败恢复与可观测性 |
