# 用户引导

> - **本文档范围**——定义可复用的引导能力、其步骤与完成契约，以及建立在该能力上的首次使用路径；视图结构归 [app-workspace](app-workspace.zh.md)，宿主字段归 [app-configuration](views/app-configuration.zh.md)。
> - **引导是数据**——引导是带步骤的声明式路径，不是某个界面；同一能力服务任何具备持久完成事实的路径。
> - **完成是事实**——步骤以持久确认完成，绝不以视图停留、点击或关闭完成。
> - **立即探索**——理解管理面板不要求供应商账号或 API key。
> - **来源诚实**——模拟历史与宿主拥有的真实工作始终可区分。
> - **失败可恢复**——每个失败指出缺什么及下一步可做的动作。

术语遵循[概念文档](../concepts.zh.md)。引导属于应用本身，不要求用户先读手册。应用管理执行和留存信息，不承担 provider 秘密配置。

## 引导能力

引导是声明式路径，不是组件。该能力拥有路径模型、步骤完成与进度留存；调用方提供路径与完成各步骤的事实。

```typescript
type StepCompletion =
  | { kind: "durable_write"; subjectRef: string }
  | { kind: "resource_selected"; subjectRef: string }
  | { kind: "record_exists"; subjectRef: string }
  | { kind: "acknowledged"; by: "user" };

interface GuideStep {
  stepId: string;
  title: string;
  body: string;
  completion: StepCompletion;
  optional?: boolean;
}

interface GuidePath {
  guideId: string;
  version: number;
  steps: GuideStep[];
}

interface GuideProgress {
  guideId: string;
  version: number;
  completedStepIds: string[];
  skippedStepIds: string[];
  updatedAt: string;
}
```

完成按声明的事实求值，不按与引导的交互求值。`durable_write` 步骤在其所属存储确认写入时完成；`resource_selected` 步骤在选定被提交时完成；`record_exists` 步骤在引用记录可读时完成；`acknowledged` 步骤仅在用户显式确认时完成。事实未成立的步骤保持未完成。

进度属于设备本地并按版本留存。版本推进时保留上一版本已完成的步骤并重新求值其余步骤，不把新步骤静默记为完成。跳过某步骤记为已跳过而非已完成，路径可从第一个未完成步骤继续。

该能力不渲染自己的视图。调用方决定路径出现在哪里、由哪个视图承载；同一路径可以内联、放在侧区或作为独立视图呈现，完成语义不变。

## 首次使用路径

首次使用是建立在该能力上的一条路径，不是能力的定义。它有终点：完成配置，跑出第一个成果，再由这个成果引出历史与分叉。

```text
首次启动
├─ 探索样本 → 隔离宿主 → 选择特性包 → 检查并交互
└─ 连接宿主 → 认证附着 → 已有 profile → 个人输入
```

探索路径附着于提供设计数据集的隔离宿主。它不需要真实 provider 配置，持续标识模拟来源，可停在设计好的长任务状态。它提供递归工作、Probe 复用、Memory、报告与工作台恢复，不只是静态欢迎导览。探索不写用户真实数据根。

## 已有宿主

桌面先发现已认证现有端点，再提供启动隔离或已配置本地宿主的入口。Web 连接提供视图的宿主或显式登记的远程宿主，不声称能发现本地文件或启动进程。发现、身份、配对和远程信任遵循 [host-connection-protocol](host-connection-protocol.zh.md)。

| 情况 | 引导 |
| --- | --- |
| 无可用宿主 | 探索场景，或显示明确的宿主启动说明 |
| 已有租约 | 附着持有者，不启动第二写入者 |
| 远程不可达 | 显示选中端点和重试，不静默退回本地 |
| 身份错误或协议不兼容 | 解释信任／兼容失败并禁用修改 |
| 缺少可选能力 | 保留可用视图，指出不支持的操作 |

## Profile 与个人输入

真实执行选择由宿主操作者预先配置的 profile。面板可通过 [app-configuration](views/app-configuration.zh.md) 编辑受支持的非秘密设置，但没有 provider key 输入、秘密导入、凭据删除或凭据验证向导。缺失／撤销凭据只呈现安全的宿主就绪状态，说明到宿主外部配置；它不阻止模拟探索。宿主连接认证仍然必需，不等于模型供应商凭据。

配置模型是引导的一部分，不是要求用户在引导之前自行满足的前置条件。首次使用路径包含它，因为刚装好 O'Hara 的用户没有 profile，而让他们去编辑配置文件，等于假定他们知道文件里该写什么。该步骤的 CLI 呈现是[引导安装](onboarding.zh.md)；面板呈现是 [app-configuration](views/app-configuration.zh.md)。两者经同一修订校验路径写入同一份 profile。

配置模型的引导步骤在一次成功补全时完成，而不是在提问结束时完成。已写入但从未验证的 profile 报告为已写入且未验证，使用户不会在第一次真实执行时才发现问题。

About Me 与 Whither 是用户撰写、Agent 不能改的输入。引导提供简短提示、部分草稿和修订校验保存，解释 Run 在开始时捕获输入，后续修改影响下一次执行而非当前任务。缺失／不可读输入指出获准资源与修复动作，不暴露宿主私有路径。空输入可以保存，但明确警告背景缺失。

### 输入占位

没有输入的数据根会为每份写一个占位，只写一次，绝不覆盖。占位是一个标题加一段 HTML 注释，说明这份文件是做什么的、什么样的内容有用。

```markdown
# About Me

<!--
Your description of yourself, written for the agent to read.

Write what the agent needs in order to work with you: your circumstances,
what you already know, what you cannot or will not do. Facts about you are
useful; a diary is not.

The agent reads this file and cannot change it. Only you edit it.
-->

<!-- ## How to talk to me -->
<!-- Uncomment the heading above, or replace this file with your own structure. -->
```

引导写成注释，因为注释是给编辑这份文件的人看的，不是给读它的 Agent 看的。HTML 注释在正文进入 prompt 前被剥离，因此从未编辑过的占位不给 Agent 的上下文贡献任何指令——它读作空，而它本来就是空的。

被注释掉的标题是建议，不是必需结构。取消注释的用户得到一个可填的小节；整份替换的用户什么也没损失。

Whither 的占位同时要求方向与判据，因为没有判据的方向无法被评估：

```markdown
# Whither

<!--
Your statement of what to aim at, written for the agent to read.

Write the outcome you want, and what would count as reaching it. A direction
without a test is not a goal: "live better" cannot be assessed, "a catalogue
that pays without me in the room" can.

The agent reads this file and cannot change it. Only you edit it.
-->
```

已有文件绝不替换。占位存在的意义是给新用户一个可编辑的东西，而覆盖一份用户已经写好的文件，等于为了省他一步而销毁他的文字。

写入内容的设置步骤在持久确认后才算完成，选择已有资源不声称发生过写入。跳过引导不把未做步骤标记为完成。

## 首个可观测结果

场景可立即推进到已知调用、闩点或报告。真实 Run 直接展示宿主进度，不要求预测完成时间。等待、中断、失败与受限均区别于完成。首个结果通过普通视图放置链接到来源、相关 Probe 与时间线事件。

首个成果是所选路线正在关注的执行发布的第一份获准可读的成果。进度、闩点或终态本身不是成果。探索路线使用隔离场景的已发布记录，链接保留模拟标识；真实路线使用已确认 Run 的已发布记录，不拿样本补位。入口链接到产出执行与确切轨迹事件；有符合条件的已记录检查点时才提供分叉。

## 就地帮助

控件直接链接执行与查看、独立分叉、检查点限制、共享 Memory 与卸任务分叉对话的解释，不要求理解 Pi 内部会话。探索控件明确标为探索控件，不当作 Agent 任务动作。

| 情况 | 解释与动作 |
| --- | --- |
| 执行失败 | 保留停止原因和历史，打开检查器或明确开始新工作 |
| 宿主丢失 | 执行被中断，不等于目标失败；重连并检查安全接续 |
| 修订冲突 | 展示持有／当前修订，保留草稿并显式重应用 |
| 记录不可读 | 显示不可用而非空内容，选择获准替代项 |
| 视图离线 | 显示最近确认位置并重连，不声称执行停止 |
| 草稿恢复 | 标明未发送／未保存，不自动提交 |

## 可观测检查

浏览器检查在没有 provider 凭据时完成探索、附着已有宿主、验证缺失 profile／就绪反馈，以及跳过后返回。场景只替换 Agent 来源，正常宿主传输、持久化和 UI 仍在路径中。原生兼容检查单独使用真实 Pi 与脚本模型来源。任何检查都不把模拟会话当作 provider 兼容证据，也不为展示首屏发起计费调用。

引导检查按各自的真实事实驱动每种完成方式：`durable_write` 步骤在其存储确认前保持未完成，被跳过的步骤记为已跳过而非已完成，版本推进保留已完成步骤并让新步骤保持未完成。同一路径在两个不同宿主中呈现，以确认该能力不渲染自己的视图。
