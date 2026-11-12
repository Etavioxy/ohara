# 呈现工具链

> - **本文档范围**——定义呈现声明、校验载荷、交互与 Reuse Heatmap；工作台附着归 [run-workspace](run-workspace.zh.md)。
> - **数据优于生成代码**——Agent 选择可信 renderer 并提供数据，不提供可执行浏览器程序。
> - **查看者关联工作**——交互呈现为获准活跃查看者发起，不在每个检查点生成。

术语遵循 [concepts.zh.md §Presentation Harness 与 §Reuse Heatmap](../concepts.zh.md)。实现采用可信 Svelte renderer 注册表。载荷／动作校验与面向 Agent 的 JSON Schema 共享声明。Renderer 使用工作台的构件与样式体系，不另起前端运行时。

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
  viewerId: string;
  capabilityId: string;
  payload: unknown;
  sourceRefs: string[];
}
```

初始注册表包含 `report`、`comparison`、`timeline` 与 `reuse_heatmap`。新增能力要求可信 renderer 代码与声明，不运行 Agent 生成的 JavaScript。发现提供标识、描述、必要数据与支持动作声明，不向每次 prompt 装入全部呈现描述。

`present` 工具提供 `describe` 与 `publish`；describe 返回获准能力及宿主分配的活跃查看者标识。发布接受 `PresentationRequest`。载荷 schema 为：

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

## 查看者与发布生命周期

```text
获准活跃查看者 → Agent 呈现请求
                          ↓ 校验
                    持久化载荷修订
                          ↓ 发布
                  查看者渲染可信能力
                          ↓ 交互
                    校验并授权动作
```

活跃查看者是已认证、已附着工作台且选中该执行并声明呈现意愿的连接。该连接拥有 `viewerId`，模型不能自行构造。主 Agent 默认启用呈现，Fork 要求显式授权；子执行仅继承针对相关查看者委派的授权。

生成前，所有者检查查看者可用性与能力访问权。无查看者时返回 `viewer_unavailable`，不启动生成。发布时再次检查查看者与来源访问权。若生成途中查看者消失，完成且已校验载荷可保留为未发布草稿，但不调度替代生成；后续显式查看者请求可重新校验后发布草稿。

呈现拥有稳定标识、单调递增修订、执行身份、来源修订及 `draft`、`published`、`superseded` 或 `withdrawn` 状态。当前修订原子发布。无效载荷返回字段级校验错误，保留先前已发布修订。来源撤权撤下受影响投影；授权重置时清除客户端缓存内容。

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

服务端认证查看者，解析已注册动作，检查当前呈现修订并校验输入。重复请求标识返回已记录结果。过时修订以冲突失败；客户端提供的效果标签或可执行函数名不采信。

`inspect` 解析获准来源材料，不修改执行。`prompt` 通过 [run-lifecycle](run-lifecycle.zh.md) 将显式用户输入提交给选中执行。`control` 在展示影响并得到用户确认后，调用该文档的修订校验控制动作。Renderer 与动作均不携带凭据或授予新作用域。Fork 报告不能隐式针对源执行。

客户端排序、过滤与选择只操作已获准载荷数据，不计为 Agent 动作。新修订中条目标识消失时清除失效选择。空数据呈现空状态；部分数据明确标注缺失来源，不编造值。

## 复用热图

热图按使用执行与来源 Probe 修订分组获准采用记录。每个单元格统计不同采用标识，携带评估及结果输出引用。载荷为：

```typescript
interface ReuseHeatmapPayload {
  executions: { id: string; label: string }[];
  probes: { id: string; revision: string; brief: string }[];
  cells: { executionId: string; probeId: string; revision: string;
    adoptionIds: string[]; decisionRefs: string[]; outputRefs: string[] }[];
}
```

CSS grid／表格通过计数编码，图例由当前显示计数范围推导；阈值不代表证据质量。零计数与被省略的未授权单元格不同。搜索出现与记录读取不计入。[probe-retrieval §采用记录](probe-retrieval.zh.md#采用记录) 拥有采用事件契约。

选择单元格展示采用理由、所采用发现与具体 Probe Record 修订，再允许打开报告及来源。聚合在构建行、列、计数与标签前检查访问权。受限 Probe 直接省略，不以占位暴露存在性。

## 失败与刷新

不支持能力与无效 schema 在发布前失败。Renderer 失败由 Svelte 构件错误边界隔离，执行继续；查看者可以检查来源报告或请求另一呈现。刷新依据来源修订变化与显式用户／Agent 请求，不由检查点无条件触发。旧发布载荷保留依据，但被替代后不当作当前结果展示。
