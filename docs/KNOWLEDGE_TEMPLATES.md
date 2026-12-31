# 知识场景模板 / Knowledge templates

知识模板只决定笔记正文结构，分类仍决定存放目录；现有 `add_knowledge` 不传模板时沿用原有格式。MCP、HTTP `POST /knowledge` 和文件桥的 `add_knowledge.args.input` 使用相同字段。写入仍走 Sediment 审批、路径权限和审计。

A template changes the note structure, not its category or access policy. Omitting it preserves the existing layout. MCP, HTTP and file-bridge proposals share input fields.

## 内置场景 / Built-in templates

`title` 和 `content` 仍为原有必填字段。选择 `template` 后，可通过 `sections` 填充对应结构，保留自由正文。

| template | 用途 / Purpose | sections 字段 |
| --- | --- | --- |
| default | 原有通用笔记 / Existing note | 原有 content |
| concept | 概念卡片 / Concept | definition, principles, examples, related |
| research | 技术研究 / Research | question, findings, evidence, openQuestions |
| guide | 操作指南 / Guide | prerequisites, steps, troubleshooting |
| decision | 决策记录 / Decision | context, options, decision, rationale |
| project | 项目记录 / Project | goal, progress, decisions, nextSteps |

技术研究示例：明确源资料和后续需要验证的事项。

```json
{
  "title": "索引服务缓存行为",
  "content": "本轮调研记录；未验证的结论不得视作事实。",
  "template": "research",
  "category": "技术",
  "source": "本地实验记录",
  "links": ["实验记录/索引缓存"],
  "sections": {
    "question": "修改笔记后的索引刷新是否有延迟？",
    "findings": "初步观察：索引异步更新。",
    "evidence": "参见实验记录与测试日志。",
    "openQuestions": "- [ ] 复测断网后重连时的索引刷新"
  }
}
```

字段名区分大小写。场景模板仅接受对应字段；未知字段或错误类型不会静默降级。sections 最多 12 项，键最长 32 个 ASCII 字符（字母开头），单项值最长 8192 字符，合计最长 32768 字符。

## 自定义 Markdown / Custom Markdown

用户可在库的允许读取目录内维护普通 Markdown 模板，如 `Sediment/knowledge/Templates/research.md`：

```markdown
## 调研说明

{{content}}

## 负责人

{{section:owner}}

## 来源

{{source}}
```

调用示例：

```json
{
  "title": "执行结果复盘",
  "content": "本轮实际测量和待验证问题。",
  "template": "custom",
  "templatePath": "Sediment/knowledge/Templates/research.md",
  "sections": {"owner": "研发"}
}
```

- 自定义模板必须是库内可读取的 .md 文件（路径最多 512 字符，模板最多 64 KiB）。模板正文必须包含 `{{content}}`，也可使用 `{{title}}`、`{{source}}` 或 `{{section:字段名}}`。未填写的 section 显示为“—”；未知占位符或未使用的输入字段会被拒绝，不执行脚本或递归展开。渲染结果最大 192 Ki 字符，拒绝常见主动脚本或转嵌语法。
- Template files are ordinary local Markdown; Sediment validates access and renders literal placeholders once. Unknown placeholders and unused section inputs are rejected.
- 模板路径与内容摘要一并写入新笔记的元数据；原模板发生变化或生成结果与冻结预览不一致时，审批拒绝并要求重提。普通权限或路径规则也不能由模板绕过。The approved bytes and template digest must match the frozen preview; changes require a new proposal.
- AI 写入保留来源及草稿、未核实状态。采纳写入不是对内容真实性的确认。Agent-authored drafts remain unverified even after a write approval.

## 知识和任务关联 / Linked verification tasks

在启用 Agent 任务的知识视图，展开“验证与关联任务”。技术研究模板中的 `待验证事项` / `Open questions` 下明确的未完成复选框可逐项委派；其他明确标记 `#task` / `#todo` 的复选框也可作为候选。不自动扫描整个知识库加入今日待办，不将空占位或已勾选事项派发。同一来源与任务内容已有活动任务时，不重复派发。

知识卡片只列上述明确的验证事项；通用待办扫描和通用委派 API 仍保留原有的笔记级任务标签语义，不改变已有用户的待办列表。

委派沿用原有审批和任务生命周期：领取 → 执行 → 提交产物 → 用户验收。知识视图展示允许访问的任务状态、来源和产物链接；查看已验收任务不等同事实复核。需要将结论写回原知识笔记时，仍然使用 `patch_note` 或其他原有受控更新入口（适用时绑定任务），由用户审核；任务验收不会私自勾选原笔记或修改内容。见 [Agent task protocol](AGENT_TASK_PROTOCOL.md)。

With Agent tasks enabled, expand **Verification and linked tasks** in the knowledge view. Explicit unchecked verification items can be delegated through the existing task and approval workflow. Related source and result notes remain accessible only under the current access policy. Acceptance never silently changes the source note.
