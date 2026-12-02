# 引导安装

> - **本文档范围**——定义交互式 `ohara onboard` 命令：它的提问、验证步骤、非交互模式与可续跑性；它呈现的引导路径归 [user-guide](user-guide.zh.md)，它写入的配置归 [app-configuration](views/app-configuration.zh.md)。
> - **引导式配置**——配置由系统问出来，不由用户写出来。刚装好 O'Hara 的用户写不出一份正确的配置，所以命令逐个询问取值，并证明结果可用。
> - **先引导，再验证**——提问结束不等于引导完成；一次真实补全成功才算完成。
> - **可续跑**——被中断的引导从第一个未完成步骤继续，而不是从头再来。
> - **历史里没有秘密**——凭据不回显读取，也绝不写入日志、shell 历史或转录。

术语遵循[概念文档 §用户指引](../concepts.zh.md)。引导安装是首次使用路径的 CLI 呈现：它询问该路径声明的那些问题，并记录相同的完成事实。

## 为什么是命令而不是文档

刚装好 O'Hara 的用户没有宿主、没有配置、没有凭据。让他们去编辑一份 TOML 文件，等于假定他们知道文件里该写什么——而那正是他们还不知道的事。

`ohara onboard` 一次问一个问题，提问前显示当前值，并且在一次真实模型调用成功之前拒绝报告成功。最后这一点，是安装向导与可用安装之间的区别。

这是 OpenClaw 引导安装的形态。O'Hara 采用它，而不是为同一个问题另造一套约定。

## 帮助不运行任何步骤

`ohara onboard --help` 打印该命令的用法并什么都不运行。求助是就命令面提出的问题，而问题不该读取数据根、写入配置或开启监听器。

这条命令面级规则与用法文本归 [run-lifecycle §Run Executable](run-lifecycle.zh.md)；本文档只声明引导安装遵守它。

## 流程

```text
ohara onboard
  │
  ├─ 1. 数据根        显示解析出的路径，再确认或修改
  ├─ 2. 供应商        从 Pi 目录中选择，按名称过滤
  ├─ 3. 凭据          粘贴 key，或在供应商提供页面时登录
  ├─ 4. 模型          从该供应商提供的模型中选择
  ├─ 5. 输入          提议打开 About Me 与 Whither
  └─ 6. 验证          一次真实补全，然后报告写了什么
```

`onboarding.ts` 里的 `ONBOARDING_STEPS` 按此顺序命名这六个 id，进度记录存储这些 id。报告不是第七步：它是验证步骤打印的东西。

每一步在写入前显示它将要写入的内容。会覆盖已有值的步骤会说明这一点，并在替换前询问。

第 2 步与第 4 步给出选择而不是空白提问，两者的候选都从目录读取，而不是从本文档里写死的一份列表读取。上游新增的供应商无需改动命令即可出现；被移除的则不再出现。

```typescript
// src/pi/model-catalog.ts
cataloguedProviders(): string[]        // Pi 目录提供的供应商 id

// src/pi/provider-configuration.ts
modelResolutionOf(resolution, model): Promise<"resolved" | "unserved" | "unusable-declaration">
```

`cataloguedProviders()` 就是 `@earendil-works/pi-ai/providers/all` 的 `getBuiltinProviders()`，某个供应商提供的模型则是同一包的 `getBuiltinModels(provider)`。两者都读取已安装的包，因此都不需要联网获取，而"列表无法获取"不是这条命令能进入的状态。

模型名只在 `modelResolutionOf` 返回 `resolved` 时被接受。这个检查走运行时而不是比较 id，因为一条声明条目能通过 id 比较却仍然过不了 `getModel`——而 `getModel` 正是启动所发出的调用。

目录不说哪些供应商仅凭 key 即可用、哪些需要先有部署。`amazon-bedrock`、`azure`、`google-vertex` 与各网关供应商针对自有端点的账号认证；其余接受 key。本文档不枚举它们——目录就是那份列表——但顺序先呈现仅凭 key 即可用的那些，使常见情形是第一行而不是一次搜索结果。

### 目录不提供的名字

第 2 步拒绝目录中不存在的供应商 id，第 4 步拒绝 `modelResolutionOf` 解析不了的模型名。两种拒绝都发生在提问的那一步，都说出被拒的值，并让该步骤仍可达。

模型拒绝是其中更要紧的一个。宿主解析不了的已写配置是一次显式启动失败，所以接受未知名字等于完成安装后在第一次真实执行时失败，而那时没有任何迹象指向安装是原因。同一个理由也使 `--verify-only` 对这类失败不够：重试修不好一个没有供应商提供的名字，因此该失败给出的是模型步骤。

目录中不存在的供应商名在第 2 步、读取任何凭据之前被拒，因此打错的供应商绝不会留下一个凭据文件。两种拒绝彼此分开，因为它们是两件事实：一件关于究竟谁提供这个模型，另一件关于这个供应商是否提供它。

## 凭据

第 3 步提供所选供应商自己声明的取得凭据的方式，并以任一方式存储。用户全程不接触变量名。

```text
? How do you want to authenticate?          ← 该供应商两者都声明
  ❯ Sign in with ChatGPT
    Paste an API key

? How do you want to authenticate?          ← 该供应商只声明 apiKey
  ❯ Paste an API key
```

选项来自目录中供应商自己的 `auth` 声明，而不是这条命令维护的一张表。声明里有 `oauth` 的供应商提供浏览器登录；只有 `apiKey` 的不提供；两者都有的两者都提供，浏览器登录在前，因为订阅持有者手上没有可粘贴的 key。

```typescript
// 目录条目，每个供应商 id 一条
interface ProviderAuth {
  apiKey?: ApiKeyAuth;   // { name, login?, check?, resolve }
  oauth?: OAuthAuth;     // { name, isSubscription?, loginLabel?, login, refresh, toAuth }
}
```

供应商两者都声明时，浏览器登录在前，因为订阅持有者手上没有可粘贴的 key。只声明 `oauth` 时——`openai-codex` 是唯一这样的条目——粘贴选项缺席，而不是显示出来再被拒。其余只声明 `apiKey`，单独显示那个选项。

选项携带的标签是声明自己的：供应商设了 `loginLabel` 就用它——`Sign in with ChatGPT`、`Sign in with OpenRouter`、`Sign in with SuperGrok or X Premium`——没设则用 `name`，因此 Anthropic 的选项读作 `Anthropic (Claude Pro/Max)`。在本文档里另写一个标签，等于给目录已经命名过的流程起第二个名字。

本文档不枚举任何集合。上游新增 `oauth` 的供应商即获得该选项，移除的即失去，无需改动此处。

**浏览器登录**通过 `Models.login` 运行供应商自己的流程。流程问它需要的东西，告诉命令该打开什么；命令不构造授权地址，因为凭猜测拼出的地址是指向虚无的地址：

```typescript
interface AuthInteraction {
  prompt(prompt: AuthPrompt): Promise<string>;  // text | secret | select
  notify(event: AuthEvent): void;               // info | auth_url | device_code
}
```

`auth_url` 事件携带要打开的地址；`device_code` 事件携带 `userCode` 与 `verificationUri`，用于在别处确认的流程。两者都由供应商拥有：兑换、令牌刷新与所存凭据的形状，都留在知道它们的那个流程里。

**粘贴 key** 不回显读取。空值使该步骤失败；值绝不回显，连截断形式也不回显。

两种方式都把凭据写入宿主私有凭据存储，该步骤只报告已存储：

```text
✓ Credential stored
```

存储是 `<数据根>/secrets/`，每个凭据引用一个文件，权限 `0600`。配置文件持有引用，绝不持有值。

### 没有可打开页面的供应商

只声明 `apiKey` 的供应商单独显示粘贴选项。在那里提供一个登录，等于构造一个供应商从未签发的地址，而被送到那里的人无从得知它为何失败。选项的缺席就是那句话：这个供应商接受 key。

### 环境变量覆盖

凭据也可以来自环境变量，这是容器或 CI 在没有交互终端时使用的方式。变量名由引用派生：`ohara://credential/anthropic` 读取 `OHARA_SECRET_ANTHROPIC`。

存储优先于环境变量。引导安装写入的凭据不会被启动宿主的那个 shell 恰好导出的变量静默替换，因为跑引导安装的用户选择了那份凭据，而没有选择那个 shell。

环境变量路径为自动化而存在。它不是教给新用户的路径，交互流程的任何步骤都不询问变量名。

## 验证

第 6 步是关键。引导安装向所选模型发送一次真实补全并等待响应。

```typescript
interface OnboardingVerification {
  profileId: string;
  model: string;
  outcome: "succeeded" | "failed";
  /** 调用失败时存在；供应商自己的错误，不是转述。 */
  error?: { code: string; message: string };
  latencyMs: number;
}
```

验证失败不回滚配置。配置保持已写入且未激活，运行报告该修哪一处，两者不是同一种修法：

| 原因 | 下一步 |
| --- | --- |
| 模型名没有供应商提供 | 回到模型步骤；`--verify-only` 修不好一个解析不了的名字 |
| 其他任何原因——凭据被拒、限流、服务中断 | `ohara onboard --verify-only`，复用已选定的配置 |

```console
$ ohara onboard --verify-only
$ ohara onboard --verify-only --profile anthropic   # 什么都没有选定时
```

`--verify-only` 验证已选定的配置，`--profile <id>` 改为指名一份。这个参数存在，是因为验证失败的配置保持已写入且未被选定：修复它的那次运行因此必须能说出它在修什么，否则这次修复没有可验证的对象。既无选定又无指名的 `--verify-only` 以「没有选定」失败并点出该字段，而不是挑一份配置来测。

在没有成功补全的情况下报告成功，意味着用户会在第一次真实执行时发现问题，而那时没有任何迹象指向安装。

### 运行打印什么

交互式运行由人阅读，因此它的常规输出是文本：写了什么、写在哪、接下来跑什么。它不打印 `OnboardingVerification` 对象。

该对象是重定向运行打印的东西。[run-lifecycle §输出模式](run-lifecycle.zh.md#输出模式)拥有这条规则——由 stdout 决定，不由开关决定——本节只记录引导安装遵守它，而不是另造一个开关。管道运行仍需的提问走 stderr，因此被管道的 stdout 保持可解析。

## 非交互模式

自动化需要同样的步骤而不带提问。交互流程询问的每个值都有对应参数。

```console
$ ohara onboard --non-interactive \
    --provider anthropic \
    --model claude-sonnet-4-5 \
    --credential-stdin \
    --accept-risk
```

`--credential-stdin` 从标准输入读取值，因此脚本传递它时不会把它放进参数列表、让进程表暴露它。`--credential-env <name>` 改为指定一个已有变量，供已经有变量的调用方使用。

`--accept-risk` 是必需的，且不由 `--non-interactive` 隐含。拥有完整系统访问权的 Agent 是真实能力，一个在不说明的情况下授予它的脚本，是一个作者没读过它做什么的脚本。

缺少必需参数时以该参数名失败，而不是回退到调用方没有选择的默认值。

## 模式

`--mode` 选择询问多少。

| 模式 | 询问 | 写入 |
| --- | --- | --- |
| `quickstart` | 只问供应商、凭据与模型 | 其余取种子值 |
| `local` | 同样三项 | `quickstart`，外加仅 loopback 绑定 |
| `manual` | 每个值，包括端口、绑定地址与认证 | 答案指名的那些 |

`local` 是默认值。`manual` 是规范名，`advanced` 作为它的别名被接受；两者都记录为 `manual`，因为配置里同一个模式的两个名字会是读者必须比对的两样东西。不属于这些的模式被拒绝并列出可接受值。

`quickstart` 与 `local` 从模式取得绑定地址，而不是从模式跳过的一道提问取得，因此被跳过的字段是模式决定的，不是这条流程留给猜测的。

## 可续跑性

引导安装记录每个已完成步骤。被中断的运行从第一个未完成步骤继续，并显示已经配置了什么。

```typescript
interface OnboardingProgress {
  completedStepIds: string[];
  /** 运行停止时正在进行的步骤，若有。 */
  interruptedAt?: string;
  updatedAt: string;
}
```

进度属于设备本地，与它写入的配置分开。删除进度不删除配置；它只让下一次运行重新提问。

## 它写什么

引导安装写入与面板相同的配置，经相同的修订校验路径。它没有私有存储。

| 步骤 | 写入 |
| --- | --- |
| `data-root` | 不写；报告解析出的路径 |
| `provider` | 尚不写；该值随配置在模型步骤写入 |
| `credential` | `<数据根>/secrets/` 下的一个文件，权限 `0600` |
| `model` | 一个 `[profiles.<id>]` 分节：供应商、模型与凭据引用 |
| `inputs` | 提议打开编辑器；仅在用户保存时写入 |
| `verify` | 不写；记录结果并报告 |

配置 id 就是该步骤写入的那个：文档没有其它配置时取供应商的 id，否则取用户确认的名字，因为并排配置的两个供应商不能都叫 `anthropic`。文档已声明该 id 时，步骤呈现该分节的当前值，替换是提问而不是覆盖。引导安装是第一份配置的唯一写入者，因为某个数据根用哪个供应商是那个 instance 自己的事实而不是产品决策，所以使启动成为可能的正是模型步骤。

引导安装同时把文档的 `selected_profile` 设成它写入的 id，因为它刚刚验证的那份配置，正是未指名配置的启动该用的。这在验证成功之后发生：验证失败的配置保持已写入且未被选定，因此之后的启动不会继承一份本次运行已经知道不通的配置。

配置文件持有凭据引用，绝不持有值。值写入凭据存储，那是权限 `0600` 的独立文件。

## 失败与恢复

| 情形 | 行为 |
| --- | --- |
| 凭据为空或被拒 | 第 3 步以供应商错误失败；不写入任何内容 |
| 浏览器登录超时 | 流程的监听器关闭，该步骤报告超时；用户可以重试或粘贴 key |
| 重定向与本次尝试不匹配 | 由供应商的流程拒绝；监听器保持打开等待正确重定向，直到超时 |
| 供应商未声明 `oauth` | 第 3 步只提供粘贴选项，并说明该供应商接受 key |
| 供应商不在目录中 | 第 2 步拒绝它，并说出最接近的目录 id |
| 该供应商不提供这个模型 | 第 4 步拒绝它并回到该步骤，因为重试修不好一个没有供应商提供的名字 |
| 验证因其他原因失败 | 配置保持已写入且未激活；`--verify-only` 重试 |
| 被中断 | 从第一个未完成步骤继续 |
| 已有配置 | 显示当前值，替换前询问 |

## 可观测检查

检查使用替身供应商，因此没有检查发起计费调用。

完成的引导安装留下一份已写入且已被选定的配置并报告验证结果。验证失败时该配置保持未激活且未被选定，且不报告成功。`--non-interactive` 缺少 `--accept-risk` 时以该参数名失败。被中断的运行从第一个未完成步骤继续。凭据绝不出现在写入的配置文件、stdout 或进度记录中。引导安装写入的凭据优先于同一引用的环境变量被读取。

两种拒绝在提问的那一步被检查。`cataloguedProviders()` 中不存在的供应商 id 在读取任何凭据之前被拒，`modelResolutionOf` 解析不了的模型名在写入配置之前被拒，因此两者都不会留下宿主启动不了的配置。

输出契约针对流检查，而不是针对开关。stdout 接在终端上的运行不打印任何 JSON 对象，stdout 被重定向的运行只打印一个。
