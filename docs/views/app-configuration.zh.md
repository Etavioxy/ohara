# 应用配置

> - **本文档范围**——定义配置面板、其分区、承载配置的 TOML 文件、宿主配置载荷、客户端偏好与授权编辑反馈；协议传输归 [host-connection-protocol](../host-connection-protocol.zh.md)。
> - **一个文件，一个真源**——配置是一份 TOML 文档；面板是它的视图，不是第二个存储。
> - **权限独立**——模型或显示设置的编辑不授予执行能力。
> - **修订可见**——用户能区分编辑值、已提交修订与正在运行的调用所用值。

配置面板是应用工作台视图，不是单次执行中的子控件。编辑过程中持续标明目标宿主。Headless 读取相同的已提交配置，不依赖视图打开。草稿与配置导航遵循 [app-workspace](../app-workspace.zh.md)。

## 分区

面板是一个视图，内含多个分区。分区是同一份文档的区域，不是独立的视图身份：切换分区改变显示内容，不改变打开了哪个视图。

| 分区 | 覆盖 |
| --- | --- |
| Profiles | 模型配置、选定的配置、供应商、非秘密设置 |
| Pi | Pi 设置与资源加载 |
| Limits | 递归、目标轮次、执行上限 |
| Tools | 目录、绑定、prompt 模板、Web Search 引用 |
| Prices | 各配置的 token 价格与币种 |
| Connection | 端口、可信 origin、远程公开 origin |
| Appearance | 主题、密度、字号、减少动效 |
| Shortcuts | 键盘绑定 |
| Notifications | 发出哪些种类的通知 |
| Authority | 有效授权与策略编辑 |

分区按上表顺序排列，每个分区有稳定标识，因此链接可以打开面板的某个分区，而不是只打开顶部。

## 配置文件

配置是一份 TOML 文档。面板编辑它，宿主读取它。不存在可能与文件不一致的第二份表示。

宿主在首次运行时写入它，即数据根没有配置文件时。默认值编译进宿主，而不是从随包分发的模板读取：默认值是产品决策，不是用户可以替换的资源。编译默认值只装每个数据根都一样的量——端口、上限、外壳需要的来源登记——绝不装因人而异的量，因为写入那种值就是产品替人决定了只有本人知道的事。已有文件绝不覆盖，解析失败的文件被报告，而不是用默认值替换。宿主完全读不出的文件是同一种失败，只是多了一个成因：它没有的权限，或一个不是普通文件的路径。宿主报出它，不按编译默认值启动；面板也报出它，而不是呈现一份可编辑的空文档——两者都会用它读不出的那个文件的默认值替换它。

文档同时指名启动未指名配置时使用哪份配置。`selected_profile` 持有该配置的 id；由 Profiles 分区写入，引导安装命令的配置库步骤也写它，未指名配置的启动按 [pi-integration §模型配置解析](../pi-integration.zh.md#模型配置解析) 解析它。两个界面经同一条带修订校验的保存编辑同一份文档，因此一次保存要么落在它读到的修订上，要么被拒绝——这正是两个界面都不是到达一份配置的唯一途径的原因。命令那一步问什么、写什么，见 [引导安装 §配置库](../onboarding.zh.md#配置库)。

什么都不选定是合法的配置，也是全新数据根所处的状态：宿主照常启动、服务并允许编辑，缺席也不属于文档可能被报告的失败。未指名配置的启动面对这样一份文档会怎样，是 [pi-integration §启动解析哪份配置](../pi-integration.zh.md#启动解析哪份配置) 的答案，因为那是启动结果而不是配置故障。选定是写明的，不由分节顺序或某个保留名推导——一次用上用户没选的配置，会把「我在为哪个模型付费」答成一个猜测。

配置 id 由一个及以上小写字母、数字或 `-` 组成，不以 `-` 开头或结尾。受限语法使由 id 派生的环境变量（见 [pi-integration §模型配置解析](../pi-integration.zh.md#模型配置解析)）就是该 id 的大写拼写，而不是重新编码过的名字。名字不使任何一份配置特殊：`default` 只是一个普通 id，一份文档用了它也没有指定回退。

因此某个数据根用哪个供应商与模型，也不属于编译默认值：那是 instance 自己的事实，是本人持有账号的那个供应商，而一个编译进宿主的值会让每个全新数据根都声称持有一份没人有的凭据。首次运行建立一份可编辑的文件，而不是一个可用的模型，提供它的是[引导安装](../onboarding.zh.md)。

首次运行不写入配置，但会写入两份输入占位，以及桌面外壳的固定应用来源 `app://ohara`，登记在 `[connection] trusted_client_origins` 下。全新数据根没有别的时刻能表态，外壳也无法替自己表态；这个来源为何必须登记属于 [desktop-app §业务请求的凭据](../desktop-app.zh.md#业务请求的凭据) 的事实。只登记这一个来源——登记是替用户做出的声明，其它条目都是用户没有做过的。

这些都是同一个动作——建立可编辑的初始状态——因此跳过引导安装的用户仍有文件可打开、有配置可编辑。

```toml
[pi]
settings = { }

[limits]
max_depth = 4
max_invocations = 32
max_runnable_children = 4
goal_round_ceiling = 12

[connection]
port = 4511
heartbeat_ms = 15000
reconnect_delay_ms = 1000
trusted_client_origins = ["app://ohara"]

[appearance]
theme = "system"
density = "comfortable"
text_scale = 1.0
reduced_motion = "system"

[shortcuts]
"Mod+K" = "command_palette"
"Mod+T" = "new_tab"
"Mod+W" = "close_tab"
"Mod+\\" = "split_right"
"Mod+1" = "select_tab_1"
```

文件同时是宿主设置与客户端偏好的真源。设备档案保存客户端偏好分区的自己那份副本，因此两台设备连接同一宿主时，外观与快捷键互不覆盖；宿主分区是共享的。

未知键被拒绝并指出键名，不被忽略：被静默丢弃的设置，是用户以为已经改过的设置。超出声明范围的取值被拒绝而非夹紧，因为夹紧后的值会被当作读者自己选的那样保存下来。

## 原始文件编辑

面板可以把配置文件作为文本在共享编辑器中打开。原始编辑是同一份文档，不是通往另一份文档的逃生口。

```typescript
interface ConfigurationFileView {
  path: string;
  revision: string;
  text: string;
  parseErrors: { line: number; column: number; message: string }[];
}
```

解析错误连同位置一起报告，文件在解析通过前不保存。解析通过但校验失败的文件按字段报告，与分区编辑器报告的方式相同，因此原始编辑与表单编辑不可能对「哪里错了」产生分歧。

从原始编辑保存同样携带预期修订，与表单保存一致。修订过期时返回冲突并保留已编辑文本；面板提供已编辑文本与当前文件的差异，而不是丢弃任何一侧。

编辑器保存时不重排文件。用户写的注释、键顺序与空白被保留，因为会重写文件的格式化器会让每次原始编辑都看起来像整文件改动。

## 快捷键

快捷键是配置，不是硬编码行为。默认绑定是 [app-design-system §键盘](../app-design-system.zh.md#键盘) 列出的那些；用户可以重新绑定其中任意一个。

```typescript
interface ShortcutBinding {
  chord: string;
  command: string;
  when?: string;
}
```

`chord` 是规范化组合键，如 `Mod+K`。`command` 命名应用已有的动作；绑定不能引入不存在的动作。`when` 可选地把绑定限定到某个上下文，因此同一组合键在不同区域可以表示不同含义。

同一上下文中解析到同一组合键的两个绑定是冲突，在文件校验时报告，而不是按优先级解决。把同一组合键绑定两次的用户犯了错误，静默挑一个会掩盖它。

命令未知的绑定被拒绝。组合键无法解析的绑定连同位置被拒绝。两者都不被静默丢弃，因为不生效的快捷键比报告原因的快捷键更糟。

## 宿主载荷

```typescript
interface ConfigurationPayload {
  selectedProfile?: string;
  profiles: { id: string; provider: string; model: string;
    settings: Record<string, unknown>; credentialRef: string }[];
  piSettings: Record<string, unknown>;
  server: { port: number; trustedClientOrigins?: string[];
    remote?: { publicOrigin: string } };
  webSearch?: { upstreamConfigurationRef: string };
  toolset: { catalogRef: string; bindingsRef: string; promptTemplatesRef: string };
  prices: { profileId: string; currency: string; inputPerToken: number;
    outputPerToken: number; cacheReadPerToken: number;
    cacheWritePerToken: number }[];
  recursion: { maxDepth: number; maxInvocations: number; maxRunnableChildren: number };
  goal: { roundCeiling: number };
  execution: { cpuCount: number; memoryBytes: number; processCount: number;
    timeoutMs: number; scratchBytes: number; outputBytes: number };
  connection: { heartbeatMs: number; reconnectDelayMs: number;
    frameBytes: number; queuedBytes: number; pageSize: number };
}
interface ConfigurationEdit {
  requestId: string;
  expectedRevision: string;
  configuration: ConfigurationPayload;
}
```

模型设置与 `piSettings` 按已安装 Pi／供应商支持的 schema 校验，不接受任意扩展代码。Profile ID 唯一。`selectedProfile` 或缺席，或为某份已声明配置的 id；指向未声明 id 与缺席是两种不同状态，只有前者是错误。整数资源上限使用安全正整数；`cpuCount` 可为正有限小数。价格是以声明币种表示的非负有限值。缺失 profile 价格表示费用未知，不是免费调用。未知键、重复 profile ID、无效引用与不支持的模型能力产生字段级错误。端口是有效非零 TCP 范围内的整数。可信 origin／公开 origin 遵循连接协议中的显式部署规则，不是任意 URL 执行设施。

编辑器呈现有效值与来源，包括存在时的环境变量来源。只读来源被标注，且不能表现为保存成功。初始设置收集显式资源上限；任何建议值都是可见的用户选择，不是静默发明的运行时限制。供应商特定的 Web Search 配置使用其上游 schema，位于受保护的引用资源中，而不是模型配置的凭据字段。

## 保存与生效

读取响应包含不可变配置修订。保存提交预期修订与请求 ID。409 冲突保留本地草稿，展示当前／提案差异；重载或重新应用均为明确操作。离开视图时保留非秘密草稿或明确决定其去向。保存成功显示新修订，区分立即生效、下次调用／输入边界、稳定后重建会话、宿主重启后生效。

运行中的调用保留其已解析配置修订。删除 profile 不能使活跃的固定修订失效。删除被选定的配置时，同一次保存即清除选定，而不是留下指向空处的选定，因为另一种做法是面板自己做出了无效配置。递归上限变更遵循 [rlm-runtime](../rlm-runtime.zh.md)。需要新会话的设置等待稳定，而不是静默重启工作。端口变更影响宿主重启；当前已发布 origin 在此之前仍然有效。未确认的保存在重连后按记录时的请求身份核对，不以新身份重复；待完成请求如何找回归 [app-workspace](../app-workspace.zh.md)。

## 凭据与权限

普通读写只包含对宿主凭据的引用，绝不包含供应商秘密。管理面板不收集、导入、移除或校验 provider key 值。它可以选择已有宿主 profile 并编辑获准的非秘密设置。缺失或撤销的凭据显示为安全的宿主就绪状态，并给出外部宿主配置指引；场景探索仍然可用。连接检查不发起自动计费模型请求。宿主会话认证独立，仍遵循 [host-connection-protocol](../host-connection-protocol.zh.md) 与 [desktop-app](../desktop-app.zh.md)。

凭据由[引导安装](../onboarding.zh.md)取得，那是 CLI 命令而不是面板界面。面板读取由此产生的就绪状态；它不成为第二个可以输入秘密的地方。这个区分是刻意的：接受 provider key 的浏览器界面，是远程页面可能被诱导模仿的界面，而面板没有这样的界面。

凭据存储是 `<数据根>/secrets/`，每个引用一个文件，权限 `0600`。配置文件持有引用，绝不持有值。派生名对应的环境变量作为自动化覆盖被读取；两者都存在时存储优先，因为跑引导安装的用户选择了那份凭据，而没有选择那个 shell。

provider 配置同样按 provider 逐条提供，变量名是 `OHARA_PROVIDER_<ID>`：标识符转大写，所有不在 `[A-Z0-9]` 内的连续字符替换为 `_`。值是该 provider 自己的配置：端点、请求形状，以及 Pi 目录本身不提供的 provider 所需的模型清单。自定义 provider 能被使用靠的就是它，[pi-integration §模型配置解析](../pi-integration.zh.md#模型配置解析) 把这个约定留给本界面。Pi 目录已提供的 provider 不需要这个变量。

声明一旦存在，就是运维对该 provider 指向何处的表态，因此两种出错方式都不忽略、都不改用目录项：读不成 provider 配置的值是宿主配置错误；读得出但描述的 provider 运行时构建不出来，同样是——模型条目缺请求形状属于后者，不是前者。两种都报出，都点出变量名，让运维知道该打开哪一行。

授权分区显示有效授权、继承、资源类别与拒绝原因。策略编辑使用仅宿主用户可用的策略路由，携带请求 ID、预期策略修订、主体／动作授权与来自 [storage](../storage.zh.md) 的继承策略引用。Agent 工具不能调用该路由。授权在实际资源与工具访问时重新校验；面板不是强制机制。撤权使受影响的订阅与缓存投影失效。放宽策略不会静默放宽已启动子调用的固定作用域。

## 客户端偏好

客户端偏好位于同一份 TOML 文档，但在设备本地分区：外观、快捷键、通知、语言、时区与默认视图放置。它们不改写宿主模型设置。主题取值与视觉令牌归 [app-design-system](../app-design-system.zh.md)；视图／布局恢复归 [app-workspace](../app-workspace.zh.md)。两台设备连接同一宿主时，字号与布局不互相覆盖。

设备的连接偏好选择默认登记宿主及侧栏范围。默认只看该宿主；用户可启用混合索引，显式选择参与的已登记宿主。混排时会话和最近访问条目标示宿主；选中宿主有无法答复的，显示部分覆盖。变更范围刷新侧栏，不改变已打开的视图、草稿、授权或选定的控制目标。侧栏和主面板不为这些偏好提供宿主切换器。

默认宿主也是「新建 Run」的启动目标；混合范围不选定启动宿主。改变默认宿主只影响之后的启动，不改变已提交请求或既有 Run。

面板把清除导航／历史、丢弃本地草稿与重置布局同任何宿主数据操作分开。清除客户端档案不删除 Memory、Probe 或执行记录。安全存储不可用时不能静默退回明文。

## 失败与可观测行为

离线视图仍可作为过期元数据读取，修改被禁用。不支持的能力说明哪个宿主无法编辑该字段。授权丢失移除秘密／受保护上下文，只保留安全的未保存提示。检查覆盖修订过期、带草稿切换宿主、缺失供应商 schema、删除已固定 profile、未选定配置的文档、选定指向未声明分节、未知价格、仅重启生效的端口设置、请求核对、带位置的 TOML 解析错误、重复快捷键组合与未知快捷键命令。任何配置检查都不把绿色表单等同于已提交的宿主记录。
