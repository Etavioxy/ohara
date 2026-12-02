# 工具执行

> - **本文档范围**——定义 Pi 工具复用、CLI 描述、Alias 提示与访问约束；RAG 归 [probe-retrieval](probe-retrieval.zh.md)。
> - **已有执行**——熟悉的 shell 命令通过已有 Bash 工具使用，不另造命令语言。
> - **描述是数据**——CLI 描述辅助理解，不授予权限。

术语遵循 [concepts.zh.md §Toolset、§Alias 与 §Capability Scope](../concepts.zh.md)。应用工具注册遵循 [pi-integration](pi-integration.zh.md)。

## 已有工具与 CLI 发现

Pi 已有工具提供常规文件系统与 shell 操作。熟悉命令不要求 Alias 注册、合成命令名或应用生成的包装。原生 shell 引用、管道、条件与重定向保留原义。O'Hara 不实现自己的 shell 解析器，也不将已有命令重新设计为 shell CLI。

Toolset 发现针对显式管理的陌生或用户定义 CLI。斜线分隔的目录路径是分类路径，同一串路径既是发现标识也是调用标识。

工具集根是数据根下的 `toolset/` 目录，其位置归 [storage §布局与所有权](storage.zh.md#布局与所有权)。根目录不存在时读作没有登记条目：一个尚未登记任何受管 CLI 的数据根是正常起点，不是故障。根目录存在但没有任何条目同样读作空。宿主不代为创建该目录，也不因为它是空的而拒绝启动。宿主读不了的根目录是另一种答案：权限不足，或路径文件系统无法寻址，属于宿主没看到的目录，而不是没有条目的目录，因此按错误报出，入口不在残缺的目录上启动。这条规则对每一层都成立，因为进不去的分类目录与根目录一样会藏住它下面的可执行文件。

最后一段是可执行名，前面每一段是它所属的分类。`finance/tax/e-tax` 指可执行文件 `e-tax`，归在 `tax` 下，`tax` 归在 `finance` 下。可执行名原样保留；分类是目录自己的归档方式，不属于命令本身。

子命令与参数不进路径，跟在路径之后作为 argv 传入。`pdfcpu` 带 `validate` 是 `_ work/design/client-a/pdfcpu validate`，不是 `_ work/design/client-a/pdfcpu/validate`。路径决定跑哪个可执行文件，其后全部内容原样传递。

分类从大到小排列，目录按环境、按领域、按用途、按项目等各种命名逻辑混合归档。`finance/tax/e-tax` 是领域到用途；`work/design/client-a/pdfcpu` 是环境到领域到项目。没有哪一条轴被优先，同一目录可以在不同层混用，层数由归档方式决定而不是固定段数。

`commandPaths` 匹配分类路径，不匹配命令命名空间。一条是精确路径或以 `/*` 结尾的分类，`*` 只占最后一段，因此覆盖归在该分类下的可执行文件。授予 `finance/tax/*` 放行归在那里的每个可执行文件；授予 `finance/tax/e-tax` 只放行那一条。两者都与同一可执行文件从别的路径调用无关。

## 调用入口

目录路径不由 shell 解析。`finance/tax/e-tax` 含斜线，bash 会把它当相对文件路径，执行恰好放在那里的文件——Agent 因此可以造出该文件，用已注册的名字跑未注册的代码。路径改为经固定入口抵达 CLI。

```console
$ _ work/design/client-a/pdfcpu validate brief.pdf
$ _ finance/tax/e-tax submit return.csv
```

上面的路径只是示例。目录项只为 Agent 调用的 CLI 而存在；宿主自己内部运行的工具，例如 [storage §Storage Extension and backup](storage.zh.md#storage-extension-与备份) 里的备份导出器，不是目录节点，不出现在这里。

`_` 是 `PATH` 上的单个可执行文件，不是 shell 别名，因此在非交互 shell 里可用，也不依赖 `expand_aliases`。它等价于 `ohara tool`：`_ work/design/client-a/pdfcpu validate brief.pdf` 与 `ohara tool work/design/client-a/pdfcpu validate brief.pdf` 是同一次调用，`_` 的存在是为了让常见情形不必带前缀。它以分类路径为第一个参数，在工具集根下解析，拒绝逃出该根的路径，按解析后的路径比对它读到的目录，通过后才执行最后一段所指的可执行文件。这一步比对的是目录自己的登记，因此它确立的是「该路径已登记」，而不是「本次调用者可以运行它」。`commandPaths` 是执行方的授予，在工具调用指名执行时生效；入口点放行任何已登记的路径，只有在被指名某次执行时才代表该执行运行。路径之后的全部内容原样传递，子命令、管道、重定向、引用与退出码与底层命令一致。

最后一段是分类而不是可执行文件时，该路径是发现请求而非调用：`_ work/design` 列出该分类的子节点，不执行任何东西。因为只有 `_` 一个入口，目录再大也只增加一个 `PATH` 条目，而不是每个节点一个。

shell 从不解析目录路径，因此放在同名相对路径上的文件永远不会被执行。`_` 也不是 shell 解析器——bash 仍然解析整条命令行，`_` 只解析它自己的第一个参数。

## 终端边界

受授权约束的命令入口是稳定边界：`_` 与 `ohara tool` 是执行到达目录可执行文件的唯一途径，两者都在工具集根下解析路径并在执行前按目录检查。后续终端面经此入口调用，而不是另开一条执行路径。

边界不包含多路复用、会话保持与终端仿真。这些是缺席而非占位：没有接口提供入口，也没有占位控件暗示即将可用。保留入口不等于拥有终端。

## CLI 描述

```typescript
interface CliDescription {
  purpose: string;
  usage: string;
  inputs: string;
  outputs: string;
  dependencies: string[];
  sideEffects: string[];
  failureBehavior: string;
}
interface CliCatalogNode {
  id: string;
  cliId: string;
  parentId?: string;
  classificationPath: string[];
  desc: CliDescription;
  traits: { effects: ("read" | "write" | "network" | "process")[];
    resourceClasses: string[] };
  revision: string;
}
```

`desc` 描述 CLI 或某个实际子命令，包含支持输入与可观察失败行为，不是 O'Hara 提供的 shell 程序。描述来自用户授权的 CLI 登记与来源文档；导入文本保留依据，不提升为系统权限。依赖与可用性在实际执行环境解析，不暴露凭据值或私有安装路径。

目录只保存一份描述与 Command Traits。Agent 发现与人类查看器使用同一获准修订。普通 Bash 命令不被枚举成强制目录。目录更新使描述缓存失效，不改变已有执行历史。

两份输入按分类路径对应，回答不同的问题：工具集根决定有哪些可执行文件、各自归在哪，带修订的配置决定每个文件被描述成什么。配置里有而根里没有的路径是不可用节点，按[工具集浏览器 §空、失败与等待状态](views/toolset-browser.zh.md#空失败与等待状态)呈现，而不是被删除：移除一个可执行文件不改写它作者写下的描述，文件放回时节点也随之恢复。根里有而配置里没有的路径是没有描述的节点，读作未登记，而不是可用。

目录登记是宿主用户的配置更新，不是 Agent 工具。[app-configuration §宿主载荷](views/app-configuration.zh.md#宿主载荷) 的 `toolset.catalogRef` 指向带修订的目录；新增、修改或删除节点是比对修订的配置写入。Alias 只在该目录上管理绑定，不能创建节点，因此 Agent 身份无法引入命令描述或其 traits。

## Command Traits

`effects` 声明命令对其环境做什么；`resourceClasses` 指明它触及的资源类。两者都是声明性证据，不是权限：它们收窄作用域允许的范围，从不放宽。

| Effect | 含义 |
| --- | --- |
| `read` | 读取宿主或应用状态，不改变它。 |
| `write` | 改变宿主文件或应用状态。 |
| `network` | 发起出站网络请求。 |
| `process` | 派生、发信号或终止进程。 |

effects 恰为 `["read"]` 的节点是声明只读；其他任何组合都是声明有状态变更。只允许只读命令的作用域在调用前拒绝有状态变更的节点。允许有状态变更命令的作用域并不因此允许所有命令路径。

`resourceClasses` 条目指明命令触及的资源类，例如 `filesystem`、`network`、`process` 或 `credential`。执行资源授权中不存在的类不能通过该命令触及；无法识别的类不授予任何权限。

登记要求非空的 `effects` 集合。traits 无法解析的节点为不可用，而不是默认为只读。

traits 在调用前检查，且从不替代执行器自身的强制。声明 `read` 的命令仍在执行的文件系统与网络限制下运行，因此错误声明不能成为唯一的安全机制。

## Alias 工具

Alias 是名为 `alias` 的模型侧工具，不是 shell 缩写或参数改写 Adapter。它将受管 CLI 绑定到统一维护的提示模板，不将 `jq` 重命名为虚构应用命令，不代理每次 Bash 调用，也不执行它所描述的 CLI。

```typescript
type AliasOperation =
  | { operation: "list"; parentId?: string }
  | { operation: "describe"; nodeId: string }
  | { operation: "bind"; cliId: string; promptTemplateRef: string;
      expectedRevision: string }
  | { operation: "unbind"; cliId: string; expectedRevision: string };

interface AliasBinding {
  cliId: string;
  promptTemplateRef: string;
  revision: string;
}
interface AliasDescription {
  nodeId: string;
  desc: CliDescription;
  traits: CliCatalogNode["traits"];
  binding?: AliasBinding;
  renderedGuidance: string;
  catalogRevision: string;
}
```

`AliasOperation` 是必需集合，不是封闭集合。实现可以声明更多操作；宿主对每个传入操作按已声明集合校验，未声明的直接拒绝，不转发。新增操作是记录在本文件里的契约变更，不是运行时扩展点。

`list` 返回可读目录节点、简短用途与可用性。`describe` 返回所选节点的 CLI desc、属性、绑定与渲染后的使用提示。宿主提供已认证执行身份，请求不能选择其他身份。`bind` 与 `unbind` 要求显式 Toolset 配置权限，比较预期修订并记录修改。读取描述不授权编辑绑定。

提示模板属于可信宿主配置，统一命令身份、desc、依赖、效果与失败处理的呈现约定；导入 CLI 文本放在带来源标识的数据段。宿主仅渲染所选描述，不在启动时注入整个目录。模板变化带修订，调用记录所用模板／目录修订。Alias 绑定不接受可执行代码或 argv 映射。

受管 CLI 经 `_` 执行。不在目录中的熟悉命令直接经 Bash 执行，用自己的名字，不经入口。命令是否熟悉决定是否需要描述提示，不决定其执行权限。

## 能力约束

```typescript
interface CapabilityScope {
  id: string;
  principalId: string;
  parentScopeRef?: string;
  toolNames: string[];
  commandPaths: string[];
  resources: { id: string; actions: ResourceAction[] }[];
  mayInvoke: boolean;
  messageRecipientIds: string[];
  presentationRecipientIds: string[];
}
```

`ResourceAction` 遵循 [storage §标识与内容](storage.zh.md#标识与内容)。作用域同时约束 Pi 模型侧工具与获准资源操作。`commandPaths` 的一条是分类路径，精确或以 `/*` 结尾的分类；它放行归在该路径下的可执行文件，不放行子命令树，因为子命令是 argv 而不是路径段。匹配针对在工具集根下解析后的路径，从不针对调用方传入的字符串，因此解析到别处的相对路径不会继承已登记名称的权限。集合访问与成员策略共同检查；创建要求集合写权限。子调用可以收窄委派，不能扩大。

宿主在工具调用与应用资源访问入口检查。Memory、Probe、原生历史与凭据保持在各自 Interface 之后。工具可见性、Alias 描述与 Command Traits 不是操作系统隔离。能无限制读取宿主的 Bash 执行器不能证明 Identity Gate 有效。现有执行器无法落实请求的受限作用域时，拒绝该调用，不静默授予无限制 Bash。

本契约要求有效访问约束，不将某个容器产品作为运行前提。异步取消传播到调用持有的工作。外部效果不明时保留 `unknown`，不按未发生自动重试。原生工具与应用工具的结果均遵循输出上限、截断标记及获准结果引用。

## 数据流标签

宿主跟踪初始输入与实际交付执行的材料／工具结果策略。子输入、消息、报告、Memory／Probe 发布与呈现载荷继承生产者读取集合限制。模型引用不能移除标签。对外披露还要求接收服务获准；授予搜索工具不等于降低私有查询内容的保密级别。派生策略求值遵循 [storage](storage.zh.md)。

## Web Search 扩展

通过 SDK 资源加载器接入已有 [pi-web-access](https://github.com/nicobailon/pi-web-access) 扩展。原生工具为 `web_search`、`fetch_content`、`get_search_content` 与 `source_check`，参数与响应 schema 归扩展维护。O'Hara 不创建 `web/search` 或 `web/read` shell 命令，不自建 provider 搜索客户端或 HTML 提取管线。

扩展是可信进程内代码，自行执行网络请求。调用前，宿主检查工具权限及外发材料策略；选择 provider 不绕过检查。Provider 配置保留为应用引用的上游配置资源，不复制出第二套凭据 schema。Agent 错误与 UI 通知必须在没有终端 UI 时工作；缺少必要凭据或能力时明确返回工具失败。

扩展搜索／抓取缓存可丢弃，不是 Memory 或 Probe 证据。宿主启动时，在加载扩展前，通过 `PI_WEB_ACCESS_CACHE_ROOT` 选择运行存储下该宿主实例的私有缓存目录。该环境设置属于整个进程，不构成会话隔离。宿主记录每个返回 response ID 的执行与策略归属，扩展调用前拒绝未授权缓存内容请求，披露前再次检查材料策略。无法落实缓存授权的工具路径不向受限会话开放。选定证据先通过上下文／材料 Interface 导入，保留来源 URL、获取时间与内容标识，再由持久 Probe 引用。缓存过期不能删除已采用报告的证据。

SDK 集成检查覆盖扩展加载、headless UI 挂点、工具取消、缓存分离与来源提取。Web 响应仍是不可信证据，不是改变作用域或注册可信代码的指令。

## Skill 与 MCP 工具

Skill 与 MCP 服务器经同一资源加载器接入，其工具进入与本地 Toolset 条目相同的授权路径。发现、连接生命周期与共同授权规则归 [pi-integration §Skill 与 MCP](pi-integration.zh.md#skill-与-mcp)。

MCP 提供的工具仅在其名称出现在有效 `toolNames` 中，且调用满足与本地工具相同的作用域检查时才被准入。Skill 声明的能力不加入 `CapabilityScope`；描述某个资源而作用域不携带该资源的 Skill 无法到达它。两者都不能把子执行的代表权拓宽到父执行之外。

连接失败、服务器不可用与调用失败是三种不同的显式状态。它们都不报告为「工具不存在」，因为无法区分「未授予」与「暂时不可达」的调用方会重试错误的对象。
