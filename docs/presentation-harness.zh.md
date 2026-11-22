# 呈现工具链

> - **本文档范围**——定义呈现声明、校验载荷与交互；热图视图归 [probe-workspace](views/probe-workspace.zh.md)，视图承载归 [app-workspace](app-workspace.zh.md)。
> - **可信渲染器**——Agent 选择可信 renderer 并提供数据，不提供可执行浏览器程序。
> - **接收方绑定**——交互呈现为获准观察接收方发起，不在每个检查点生成。
> - **接收方是会话**——该标识命名一条正在观察的连接，随该连接结束而失效并在发布时复查；它绝不是持久的主体身份。

术语遵循 [concepts.zh.md §Presentation Harness 与 §Reuse Heatmap](../concepts.zh.md)。载荷／动作校验与面向 Agent 的 JSON Schema 共享声明。Renderer 使用工作台的构件与样式体系，不另起前端运行时。

## 能力声明

```typescript
interface PresentationCapability {
  id: string;
  description: string;
  payloadSchema: object;
  actions: { id: string; inputSchema: object;
    effect: "inspect" | "prompt" | "control" }[];
}
interface PresentationRequest {
  requestId: string;
  executionId: string;
  recipientId: string;
  capabilityId: string;
  payload: unknown;
  sourceRefs: string[];
}
```

注册表包含 `report`、`comparison`、`timeline` 与 `reuse_heatmap`。新增能力要求可信 renderer 代码与声明，不运行 Agent 生成的 JavaScript。发现提供标识、描述、必要数据与支持动作声明，不向每次 prompt 装入全部呈现描述。

`present` 工具提供 `describe` 与 `publish`；describe 返回获准能力及宿主分配的观察接收方标识。发布接受 `PresentationRequest`。载荷 schema 为：

```typescript
type Evidence = { ref: string; label: string };
type ReportPayload = { title: string; markdown: string; evidence: Evidence[] };
type ComparisonPayload = { title: string;
  columns: { id: string; label: string }[];
  rows: { id: string; label: string;
    cells: Record<string, string | number | boolean | Evidence> }[] };
type TimelinePayload = { title: string;
  items: { id: string; label: string; start: string; end?: string;
    evidence: Evidence[] }[] };
```

列／条目标识必须唯一，单元格必须引用已声明列，区间结束不能早于开始。内建动作标识为 `open_source`（`inspect`）、`ask`（`prompt`）与 `execution_control`（`control`）；输入分别携带记录引用、用户文本或 [run-lifecycle](run-lifecycle.zh.md) 的 ExecutionAction。每个已发布能力仅启用其声明动作。

`report` 接受标题、Markdown 正文与证据引用。`comparison` 接受列声明及按稳定条目标识组织的行；单元格值为文本、有限数值、布尔值或证据引用。`timeline` 接受带标签的 UTC 时间点／区间及关联证据引用，按开始时间与稳定条目标识排序。缺失区间端点显示开放，不自行补值。`reuse_heatmap` 使用下文数据契约。

Markdown 作为经过校验的结构化内容由可信 Svelte 构件渲染，禁用原始 HTML。链接允许 HTTP／HTTPS 与经过验证的应用记录引用；可执行 URL scheme 与嵌入脚本被拒绝。文本按文本渲染，不通过 `{@html}` 注入。来源元数据不能绕过这些规则。Renderer 消费 Markdown 语法树；不支持的节点按纯文本保留，不转为可执行标记。

## 接收方与发布生命周期

```text
获准接收方 → Agent 呈现请求
                          ↓ 校验
                    持久化载荷修订
                          ↓ 发布
                  接收方渲染可信能力
                          ↓ 交互
                    校验并授权动作
```

呈现面向当前正在观察该执行的接收方。接收方标识由宿主分配，模型不能自行构造。主 Agent 默认启用呈现，Fork 要求显式授权；子执行仅继承针对相关接收方委派的授权。

接收方标识命名的是一个正在观察的连接，而不是一个主体。观察是会话状态：它属于承载它的那条连接，并随该连接结束而结束。因此同一主体的两个读者是各自独立观察的两个接收方，关闭其中一个不影响另一个。`presentationRecipientIds` 与 `messageRecipientIds` 因此是分属不同对象的两个列表——前者命名正在观察的连接，后者命名主体——两者不可互相替代，也不可相互比较。

正是这个生命周期决定可用性要问两次。生成前，宿主检查接收方可用性与能力访问权；无接收方可用时，调用返回 `recipient_unavailable`，不启动生成。发布时再次检查接收方与来源访问权，因为承载该标识的连接可能在生成期间结束。已完成且已校验的载荷在接收方消失时可保留为未发布草稿，但不调度替代生成；后续显式请求可重新校验后发布草稿。这次复查不是防御性冗余：宿主签发的标识是对某个会话的陈述，而会话恰恰可能活不过它请求的那项工作。

呈现拥有稳定标识、单调递增修订、执行身份、来源修订及 `draft`、`published`、`superseded` 或 `withdrawn` 状态。当前修订原子发布。无效载荷返回字段级校验错误，保留先前已发布修订。来源撤权撤下受影响投影；授权重置时清除客户端缓存内容。

已发布呈现通常通过 [app-workspace](app-workspace.zh.md) 打开为独立 `presentation` 视图。移动、恢复或打开视图不重新生成载荷，不重复操作。同报告身份默认复用匹配视图，显式复制视图允许修订并排比较。可检查预览通过同一内容模块支持 Open in Tab。

## 交互 Interface

```typescript
interface PresentationAction {
  requestId: string;
  presentationId: string;
  expectedRevision: number;
  actionId: string;
  input: unknown;
}
```

服务端认证接收方，解析已注册动作，检查当前呈现修订并校验输入。重复请求标识返回已记录结果。过时修订以冲突失败；客户端提供的效果标签或可执行函数名不采信。

`inspect` 解析获准来源材料，不修改执行。`prompt` 通过 [run-lifecycle](run-lifecycle.zh.md) 将显式用户输入提交给选中执行。`control` 在展示影响并得到用户确认后，调用该文档的修订校验控制动作。Renderer 与动作均不携带凭据或授予新作用域。Fork 报告不能隐式针对源执行。

发送 `prompt` 或 `control` 前，工作台记录宿主／请求引用及发起时的报告修订和动作。请求未结算时，原控件显示待定且不可再次发送该动作。答复丢失时沿用工作台的请求核对，不重放动作；原控件仍存在则在那里显示结算结果，否则在工作台恢复入口显示，不把结果改指新修订。拒绝结束待定并说明原因。`inspect` 不进入这条修改流程。

客户端排序、过滤与选择只操作已获准载荷数据，不计为 Agent 动作。新修订中条目标识消失时清除失效选择。空数据呈现空状态；部分数据明确标注缺失来源，不编造值。

## 复用热图

`reuse_heatmap` 能力复用 [probe-workspace](views/probe-workspace.zh.md) 定义的日历／列表／矩阵模块及序列化视图选择，包括指标、时区与标签筛选。不再声明第二套热图数据模型，也不接受 Agent 自行填写计数。宿主验证选择，解析获准活动来源，将查询快照与具体来源修订随呈现记录。[probe-retrieval](probe-retrieval.zh.md) 仍是采用依据的唯一归属。

渲染已发布报告时，先校验当前访问权，再使用其记录的来源快照。快照不可用时明确显示，不静默替换成实时总量。日历选择、关系检查、不同 Probe 与采用事件计数以及零／未知／省略状态均遵循共享模块。打开报告证据发送普通应用工作台视图意图，保留报告来源。

## 失败与刷新

不支持能力与无效 schema 在发布前失败。Renderer 失败由 Svelte 构件错误边界隔离，执行继续；接收方可以检查来源报告或请求另一呈现。刷新依据来源修订变化与显式用户／Agent 请求，不由检查点无条件触发。旧发布载荷保留依据，但被替代后不当作当前结果展示。
