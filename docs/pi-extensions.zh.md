# Pi 扩展

> - **本文档范围**——定义 Pi 扩展如何被描述、获取、安装、更新与挂接，以及执行这些的 `ohara pi` 命令族；会话构造与工具注册归 [pi-integration](pi-integration.zh.md)，配置文件归 [app-configuration](views/app-configuration.zh.md)。
> - **兼容面，不是模型**——Pi 扩展是兼容面。O'Hara 自己的扩展系统是另一份设计；本文档只覆盖 Pi 这一侧。
> - **封装而非重造**——宿主封装 Pi 自身的安装机制。它增加的是获取策略、凭证与命令记录；它不增加的是另一套安装 Pi 扩展的方式。
> - **命令是读出来的，不是推导的**——宿主从不猜测仓库如何构建。Agent 阅读仓库并记录命令；宿主执行它们。
> - **安装不是授权**——已安装的扩展不是已授权的扩展，其声明的工具仍须通过能力作用域。

术语遵循[概念文档 §Pi 扩展](../concepts.zh.md)。Pi 扩展是为 Pi 增加能力的可分发单元。它经 [run-lifecycle §Run Executable](run-lifecycle.zh.md#run-executable) 安装、更新与注册，由后者拥有加载它的进程。

## 为什么宿主不自己构建

仓库各不相同：一个需要包管理器，另一个需要构建步骤，第三个需要原生模块。推导安装方案的宿主，只对作者预料到的布局有效，对其他每一种都失败。

因此宿主记录 Agent 从仓库中读出的命令，并代用户执行它们。这正是同一机制能跨越从未约定过布局的作者，也正是扩展能添加宿主没有概念的 hook 的原因。

这是兼容面的性质，不是 O'Hara 自有扩展设计的性质。第一方扩展有 O'Hara 定义的布局，因此可以由宿主构建；第三方 Pi 扩展没有，因此不能。

```typescript
interface PiExtension {
  extensionId: string;
  name: string;
  description: string;
  source: {
    kind: "github" | "local";
    /** github 来源为仓库 URL；local 来源为绝对路径。 */
    location: string;
    /** 可选固定 ref；缺省表示默认分支。 */
    ref?: string;
  };
  version?: string;
  commands: {
    install: string;
    update: string;
    /** 扩展能报告版本时，宿主如何得知已安装版本。 */
    version?: string;
    /** 扩展需要的额外 hook，按宿主的 hook 名索引。 */
    hooks?: Record<string, string>;
  };
  /** 谁提供了这些命令；宿主为每个字段记录来源。 */
  commandProvenance: { field: string; by: "agent" | "user"; at: string }[];
  declaredTools: string[];
  state: "available" | "installing" | "installed" | "failed" | "update_available";
  installedVersion?: string;
  lastError?: { code: string; message: string; at: string };
}
```

`source.location` 是仓库 URL，不是 tarball URL，也不是包名：宿主记录扩展来自哪里，以便后续更新解析同一来源。`ref` 固定分支、标签或提交；未固定的扩展更新到默认分支的当前内容，这是用户做出的选择，不是宿主假定的默认。

`commands` 是被记录的，绝不推导。每个命令是以扩展目录为工作目录的 shell 调用，且不与用户输入做插值。`hooks` 携带扩展在宿主命名的时点所需的命令——安装后步骤、会话启动步骤——因此扩展可以挂接宿主没有内建概念的行为。

`commandProvenance` 记录谁提供了每个命令。Agent 从仓库读出的命令与用户键入的命令都有效，读者能区分两者。

`commands.version` 可选。存在时，宿主在安装或更新后运行它以得知已安装版本；缺失时 `installedVersion` 保持未知，而不是从仓库猜测。

安装与注册是两步。已安装的扩展不是已授权的扩展：`declaredTools` 是声明，每个工具仍须通过 [tool-execution §能力强制](tool-execution.zh.md#能力约束) 的作用域检查。安装扩展绝不拓宽作用域。

安装失败记录 `lastError` 并让扩展保持 `failed`；它不静默重试。更新失败保留先前已安装版本并报告失败，因为半更新的扩展比陈旧的扩展更糟。

## 安装凭证

记录命令是一次配置写入，而一次导致 shell 执行的配置写入正是攻击者想要的。因此宿主要求凭证。

```typescript
interface InstallationGrant {
  grantId: string;
  extensionId: string;
  /** 该凭证唯一可写的字段。 */
  fields: ("install" | "update" | "version" | "hooks")[];
  issuedAt: string;
  expiresAt: string;
  /** 绑定到请求它的对话。 */
  conversationId: string;
}
```

凭证在应用打开辅助安装对话时签发，并注入该对话的 prompt。它限定到一个扩展与命令字段，因此被攻破或混淆的 Agent 无法用它改写无关扩展，也无法触碰任何其他配置。

没有有效凭证的写入以 `installation_grant_required` 拒绝，拒绝会指出扩展。已过期、指向不同扩展、或为不同对话签发的凭证以同样方式拒绝；宿主不解释哪一项检查失败，因为这种区分只对探测者有用。

凭证不是 provider 凭据，也不存入配置文件。它存活于请求它的对话，并在该对话结束时丢弃。

## 获取策略

宿主经配置的代理获取扩展来源，而不是直接访问网络。代理是部署配置，不是按扩展的设置，因此扩展不能选择绕过它。

```typescript
interface ExtensionFetchPolicy {
  proxyUrl?: string;
  allowedHosts: string[];
  timeoutMs: number;
}
```

主机不在 `allowedHosts` 中的来源在发出任何请求前被拒绝。拒绝会指出主机，使用户能区分策略拒绝与网络失败。

策略在配置文件中显式配置，而不是从宿主恰好拥有的环境变量继承：

```toml
[extensions.fetch]
proxy_url = "http://127.0.0.1:7890"
allowed_hosts = ["github.com", "codeload.github.com"]
timeout_ms = 60000
```

`proxy_url` 未设置表示直连，这是用户通过不设置它而做出的决定，不是宿主选择的回退。

## 命令族

扩展管理是 `ohara pi`，可执行程序的一个子命令族。它不是对 Pi CLI 的透传：宿主定义有限的操作集，校验每个参数，并拥有帮助文本。没有对应 O'Hara 操作的 Pi 命令，不能经此命令族到达。

```console
$ ohara pi list
$ ohara pi add <extension-id> --source <github-url> [--ref <ref>]
$ ohara pi install <extension-id> --grant <grant-id>
$ ohara pi update <extension-id> --grant <grant-id>
$ ohara pi remove <extension-id>
$ ohara pi commands <extension-id> --grant <grant-id> --install <command> --update <command> [--version <command>]
$ ohara pi hook <extension-id> run <hook-name>
```

每个子命令打印一个 JSON 对象，遵循与其他控制子命令相同的退出码契约。

| 子命令 | 作用 | 需要凭证 |
| --- | --- | --- |
| `list` | 列出已记录扩展及其状态与已安装版本 | 否 |
| `add` | 记录来源；让扩展保持 `available` | 否 |
| `install` | 先按获取策略解析来源，再运行已记录的安装命令 | 是 |
| `update` | 同上，针对已记录的更新命令 | 是 |
| `remove` | 移除记录；不删除扩展安装的文件 | 否 |
| `commands` | 写入命令字段 | 是 |
| `hook` | 在扩展目录中运行一条已记录的 hook | 否 |

`add` 与 `install` 分开，使用户可以只登记而不安装，也让 Agent 在任何东西运行前先填入命令。

`install` 与 `update` 是执行已记录命令的唯一路径。它们先按 `ExtensionFetchPolicy` 解析来源，因此被阻止的主机在任何 shell 运行前就失败。

子命令族就是全部界面。不存在 Agent 能到达的独立宿主侧函数，因为第二个入口点会成为第二处需要强制凭证与获取策略的地方。

### 帮助文本

命令族拥有自己的帮助。`ohara pi --help` 列出上述七个操作及其参数与凭证要求，每个子命令的帮助写明它写入哪些字段。帮助由解析器校验所用的同一份声明生成，因此文档化的参数与被接受的参数不可能漂移。

帮助不提及 Pi 自身的 CLI 命令。需要那些的用户去读 Pi 的文档；本命令族只记录 O'Hara 提供什么。

## 辅助安装

不带命令的扩展借助 Agent 安装。应用打开一个无任务的对话——一个没有来源任务、没有分配的 `fork` 视图——请 Agent 检查仓库并提议命令。

```text
用户：安装这个扩展
  │
  ├─ 宿主记录来源，state = available
  ├─ 宿主为该扩展签发 InstallationGrant
  ├─ 打开无任务 fork 对话，prompt 携带该凭证
  ├─ Agent 阅读仓库，提议 install/update/version/hooks
  ├─ Agent 经 `ohara pi commands --grant` 写入它们
  ├─ 用户审阅已记录的命令
  └─ 宿主运行 `ohara pi install --grant`
```

该对话是普通 `fork` 视图：没有任务、没有目标、没有返回槽，也不成为一次 `Run`。它唯一的产物是用户确认的命令集。

无法确定扩展如何构建的 Agent 如实说明并且不记录任何内容。猜测的命令比没有命令更糟，因为它在安装时失败，而错误看起来像扩展本身的问题。

## 验证

检查使用本地夹具仓库与替身获取策略，因此没有检查访问网络。

已记录的命令在扩展目录中运行并报告其退出码。主机不在 `allowedHosts` 中的来源在任何进程启动前被拒绝。无凭证的写入以 `installation_grant_required` 拒绝，指向不同扩展的凭证以同样方式拒绝。安装失败让扩展保持 `failed` 并带 `lastError`，且不重试。更新失败保留先前已安装版本。`ohara pi --help` 恰好列出七个操作，且没有子命令接受其帮助未记录的参数。
