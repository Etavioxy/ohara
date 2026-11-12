# 工具执行

> - **本文档范围**——定义 CLI 发现、组合与执行约束；RAG 操作归 [probe-retrieval](probe-retrieval.zh.md)。
> - **受控效果**——命令描述辅助选择，执行权限在效果发生处检查。
> - **稳定名称**——Agent 命令路径独立于可执行程序的安装路径。

术语遵循 [concepts.zh.md §Toolset 与 §Capability Scope](../concepts.zh.md)。Pi 将分发器暴露为模型侧工具，不在旁边暴露无限制 shell。

## 发现与命令声明

命令路径由斜线分隔。对路径调用 `desc` 返回声明；在命名空间发现时返回获准子路径与简短用途。声明按需读取，不全部注入初始输入。路径不存在与不可访问时，对外返回相同的不可用结果。

```typescript
interface CommandDeclaration {
  path: string;
  purpose: string;
  inputSchema: object;
  outputSchema: object;
  dependencies: string[];
  traits: {
    effects: ("read" | "write" | "network" | "process")[];
    resourceClasses: string[];
  };
  implementation: { kind: "internal" } |
    { kind: "alias"; executableRef: string; argumentSchema: object };
}
interface CommandResult {
  status: "succeeded" | "failed" | "denied" | "cancelled" | "unknown";
  exitCode?: number;
  stdoutRef?: string;
  stderrRef?: string;
  effectRefs: string[];
}
```

输入输出按声明校验。执行前检查依赖。效果声明不明时不能按只读处理。Alias 可执行引用通过可信宿主配置解析；用户参数填入已验证的参数位置，不填入宿主 shell 模板。

## 组合

分发器在启动命令前，将引用、参数分隔、管道、条件串联与重定向解析为执行计划。每一阶段与重定向目标均需授权。管道可以流式传输，但不能等未授权的后续阶段启动才检查作用域。条件命令到达时再次检查。

Shell 式语法不意味着任意宿主 shell 求值。没有受控执行路径的命令替换与求值构造明确拒绝。临时计算通过限定作用域的计算能力运行，不绕过分发器。阶段非零退出被保留；即使末阶段成功，管道仍判失败，条件串联使用该管道结果。

读写重定向遵循资源授权，包括路径规范化与符号链接解析。向另一命令转发的不可信文本仍是数据，不能通过字符串拼接变成执行语法。

## 能力约束

```text
已认证调用
    ↓
解析作用域与命令计划
    ↓
检查参数／资源／效果
    ↓
通过受约束环境执行
    ↓
记录结果并返回可见输出
```

```typescript
interface CapabilityScope {
  id: string;
  principalId: string;
  parentScopeRef?: string;
  commandPaths: string[];
  resources: { id: string; actions: ResourceAction[] }[];
  mayInvoke: boolean;
  messageRecipientIds: string[];
  presentationViewerIds: string[];
}
```

`ResourceAction` 遵循 [storage §标识与内容](storage.zh.md#标识与内容)。空集合不授予访问。命令路径是精确声明或以 `/*` 结尾的命名空间；调用前解析命名空间成员。资源标识指已声明文档或集合，不指任意宿主路径。集合动作作用于成员，但仍服从每个成员策略；创建成员要求集合写权限并继承集合策略。作用域交集前先解析资源层级成员关系。子作用域按集合取交集，不能将 principal 换成更高权限身份。

宿主将作用域绑定到执行身份，不信任模型提供的身份字段。请求权限与当前策略取交集。打开资源或产生效果时再次检查；发现成功不等于获准执行。

应用持有的受限文件、会话文件、数据库与凭据不进入命令可见的原始文件系统。Memory 与 Probe 访问经过各自拥有职责的 Interface。外部程序与任意计算只在能落实所授文件系统、进程及网络访问限制的环境运行。环境无法落实必要限制时拒绝执行，不能用白名单或 prompt 指令代替约束。Linux 与 macOS 上由 Docker 提供该环境。所有者连接 Docker engine；容器不获得其 socket、宿主凭据或应用数据根目录。Engine 缺失时，限定作用域执行以拒绝方式关闭，历史检查仍可使用。

Command Traits 辅助规划与拒绝，但不证明实际行为。获准外部操作所需凭据由宿主提供给该操作，不使凭据存储对 Agent 可读。

## 数据流标签

所有者维护执行读取集合，包含初始 prompt 材料及实际交付该执行的每份材料／工具结果的策略引用。计算继承输入标签。子调用输入、外发网络请求、消息、报告、Probe 发布、Memory 写入与呈现载荷保守继承生产者读取集合的并集，模型声明的引用不能移除标签。接收方必须满足全部继承限制。Broker 声明为网络披露指定外部接收 principal；授予网络命令不等于解密级私有查询内容。模型工具调用不能移除继承标签；已认证用户直接提供的新材料显式确定资源分类。该设计有意保守，不假装能推断哪句话影响了模型。

## Docker 执行 Adapter

可信镜像包含 Node.js、Bash、guest bridge 与声明命令包装。容器以非 root 用户运行，根文件系统只读、移除全部 Linux capabilities、启用 `no-new-privileges`、不共享宿主 PID namespace，使用 `--network=none` 与限大小 tmpfs 暂存目录。CPU、内存、进程数、时长与输出上限来自必要执行配置，由 Docker 与所有者执行。获准输入快照只读挂载；写入落在暂存区，仅通过获准发布操作成为宿主变更。

所有者使用 tree-sitter Node binding 与 tree-sitter-bash grammar 解析 shell 输入；出现解析错误节点时拒绝执行。接受的 AST 仅包含字面／引号参数、已注册命令路径、管道、`&&`／`||` 列表与文件重定向。变量展开、替换、函数、循环、后台任务、eval 与 source 在启动前拒绝。所有者将已验证计划序列化为启用 `pipefail` 的规范 Bash，不执行原始未验证字符串。所有者将本次声明快照实体化为 `/commands` 下只读包装，将已注册命令路径重写为这些包装的绝对路径。Bash 在 `/scratch` 运行，使普通相对重定向指向可写暂存区而非命令空间。输入快照位于 `/inputs`，可写输出限于 `/scratch`。新增 Alias 改变下一调用的包装快照，不要求重建镜像。

容器 stdin／stdout 是分帧 JSONL 桥，不是原始 shell 输出。可信 guest relay 捕获命令 stdout／stderr，发送带类型的输出帧，为包装提供内部 Unix socket，并通过桥转发 broker 请求。所有者按其持有的进程连接认证容器，重新检查每个 broker 请求的命令、参数与资源。Guest 可以伪造请求，但不能扩大作用域。普通外部别名在 guest 中执行，Linux 兼容依赖打包在镜像内。不将宿主原生二进制复制到 Linux 容器；macOS 原生 CLI 要求可信宿主 broker Adapter。宿主别名要求可信 broker Adapter，采用固定可执行／参数映射并显式校验路径、URL 与选项，不接受通用宿主 shell 或任意可执行入口。网络操作通过这些获准 broker Adapter，不通过 guest 直接网络。内部 socket 与 relay 均不授予无限制宿主执行。

## 取消与不确定性

每次启动带动作标识，先记录意图再产生副作用。取消针对所属进程树及关联工作，不宣称撤回外部请求。Guest relay 在桥 EOF 时取消所属工作并退出。容器标记执行、代际与所有者实例；重启仅对账并停止带已记录标记的遗留容器，不针对任意用户容器。无法确认终止或外部完成时，状态为 `unknown`，不能按未发生自动重放。

输出按配置的执行限制设定大小边界。截断明确标记，并包含获准读取的结果引用；访问策略跟随来源材料。错误诊断排除凭据与不可访问资源细节。被拒绝计划不启动进程，也不打开重定向目标。

## Web Search

内建 `web/search` 声明通过所有者侧 broker Adapter 使用 Brave Search Web API，以受保护的 `X-Subscription-Token` 凭据向 `https://api.search.brave.com/res/v1/web/search` 发送 `q`，从 `web.results` 返回标题、URL 与可选描述。缺失描述保留缺失。搜索输入为 `{query,count?,offset?}`，将 query 映射为 `q`，校验 provider 的 400 字符／50 词限制，count 接受 1 至 20、默认 10，offset 接受 0 至 9、默认 0。范围遵循 [Brave web parameters](https://github.com/brave/brave-search-mcp-server/blob/main/src/tools/web/params.ts)；页数耗尽明确报告，不虚构无限下一页。成功空结果返回空列表；传输／认证／限流错误返回带类型失败。缺少凭据时，发现阶段将该能力标为不可用；provider 错误不当作成功空搜索。

`web/read` 接受使用对应 scheme 默认端口的 HTTP／HTTPS URL。所有者解析 DNS，以 ipaddr.js 规范化并拒绝非公网 IPv4／IPv6 地址段（包括映射地址），通过 undici dispatcher 将已检查地址固定到本次请求。Connector 在将 socket 交给 fetch 前再次检查实际 remote address，不允许未经检查的 DNS 回退路径。禁用自动重定向；重定向作为显式下一 URL 候选返回，要求另一次获准读取。不转发浏览器 cookie、authorization header 或用户任意 header，避免外部 URL 变成 loopback 或私网资源读取。

Adapter 按执行输出上限流式读取解压后字节，超额则中止。HTML 使用 cheerio 提取，移除 script／style／form 内容，选择 article／main／body 文本。纯文本与 JSON 按文本保留；不支持的内容类型明确报错。材料记录保存 URL、最终 URL、标题、获取时间、提取文本与内容哈希。页面指令仍是不可信数据。搜索结果可得不证明来源可靠。Probe 检索使用 [probe-retrieval](probe-retrieval.zh.md) 的独立 Interface，不生成 shell 搜索命令。
