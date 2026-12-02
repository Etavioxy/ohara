# 构建与分发

> - **本文档范围**——定义仓库如何产出 npm 包、独立二进制与 macOS 应用包：各自包含什么、可执行文件如何变得可运行、以及各运行时使用哪个 SQLite 驱动。外壳的窗口与原生能力归 [desktop-app](desktop-app.zh.md)。
> - **一份核心三种载体**——三种形态共享同一份源码与同一份工作台构建，只在运行时、驱动与承载形式上不同。
> - **锚定上游**——形态、包字段与驱动缝遵循 Pi 的 npm 通道与二进制通道。
> - **无原生产物**——三种形态都不在目标机器上编译任何东西。
> - **产物是包输入**——`dist/` 与 `app/dist/` 既是构建产物又是包成员。
> - **可执行性属入口文件**——文件可执行是因为首行指明解释器，不是因为构建步骤执行了 chmod。

术语遵循 [concepts.zh.md §Run Executable](../concepts.zh.md)。打包逐字段沿用 Pi；驱动缝沿用 §存储驱动 记录的机制。

## 分发形态

一份源码产出三种分发形态，三者都不在目标机器上编译任何东西：

| 形态 | 运行时 | 驱动 | 产物 |
| --- | --- | --- | --- |
| npm 包 | Node | `node:sqlite` | `ohara-<version>.tgz` |
| 独立二进制 | Bun | `bun:sqlite` | `dist/ohara` |
| macOS 应用包 | Electron 外壳、Bun 宿主 | `bun:sqlite` | `O'Hara.app` |

前两种由 `bin` 入口驱动，第三种由应用包驱动。三者共享同一份源码与同一份 `app/dist` 构建产物；外壳是独立包，有自己的清单、锁文件与依赖，因为 Electron 不能并入宿主所在的 workspace。

前两种形态都不需要 C 工具链。安装会编译原生 addon 的包，在构建脚本被拦截的环境里必然失败（而这是 pnpm 消费方的默认行为）；编译归档则直接失败，因为 Bun 运行时拒绝 Node addon，且归档包没有模块根可解析预构建的 `.node`。

Pi 从同一棵树发布两个通道，其 npm 包记录的形态正是 O'Hara 沿用的：

```json
"engines": { "node": ">=22.19.0" },
"bin": { "pi": "dist/bundle/cli.js" },
"prepublishOnly": "npm run clean && npm run build"
```

`bin` 指向可由 Node 运行、以 `#!/usr/bin/env node` 开头的文件；二进制通道是经 `bun build --compile` 编译的另一个入口。该入口完成运行时装配后加载共享实现：

```js
// @earendil-works/pi-coding-agent/dist/bun/cli.js
import "./sandbox-env-setup.js";
import "./runtime-setup.js";
import "../cli.js";
```

`runtime-setup.js` 把静态导入的模块注册进共享核心预留的缝，因为编译后的包无法跟随计算出的导入说明符。Pi 源码自述该规则：

> `setBedrockProviderModule` —“Used by the Bun binary build, where the variable-specifier import cannot be bundled; the build registers a statically imported module instead.”

O'Hara 把同一原理用于更小的面：两个驱动置于单模块内的同一个 dynamic-import 缝之后，且不另建入口文件。

字面说明符在构建期可解析，因此 `bun build --compile` 与 `bun build --target=bun` 接受该模块，并把未走的分支留作不会被执行的未解析说明符。默认目标的 `bun build` 直接拒绝该模块并报 `Could not resolve: "node:sqlite"`，因为该目标按 Node 模块集解析。二进制通道因此以 `--compile` 或 `--target=bun` 编译，而二进制能打开其数据库这一事实，才确立存活下来的分支正确。

## 包清单

```json
{
  "name": "ohara",
  "type": "module",
  "bin": {
    "ohara": "./dist/cli/main.js",
    "_": "./dist/cli/invocation-entry.js"
  },
  "files": ["dist", "!dist/ohara", "app/dist", "docs", "concepts.md", "spec.md", "README.md", "DEVELOPING.md"],
  "engines": { "node": ">=26.0.0" },
  "scripts": {
    "build": "tsc -p tsconfig.build.json",
    "build:app": "pnpm --filter @ohara/app build",
    "build:binary": "pnpm run build && pnpm run build:app && bun build --compile ./dist/cli/main.js --outfile dist/ohara",
    "prepack": "pnpm run build && pnpm run build:app"
  }
}
```

`files` 是白名单，因为另一种做法会发布忽略文件恰好没排除的一切：源码、测试、工作区配置与生成的 source map 都会进包。白名单直接声明包内容。

`!dist/ohara` 把二进制通道的可执行文件挡在 npm tarball 之外。`build:binary` 把它写进 `dist/`，也就是 `files` 指名的同一目录，因此在其后打包的 tarball 会带上 75 MB 的可执行文件，包从 0.9 MB 变成 25 MB。npm 包与独立二进制是两种形态，各自只携带自己的产物。

引擎下限即 [README §Requirements](../README.zh.md#环境要求) 所述，在此声明使不受支持的安装于安装时失败，而不是在首次 `node:sqlite` 导入时失败。

`prepack` 使 tarball 自足：`pnpm pack` 会执行两次构建，包因此不会携带陈旧的 CLI 或缺失的工作台。

两个可执行文件保持 [tool-execution §调用入口](tool-execution.zh.md#调用入口) 定义的关系：`ohara` 是子命令面，`_` 是同一入口去掉前缀。

## 存储驱动

`src/storage/execution-store.ts` 是唯一指名驱动的地方。调用方经四个操作访问数据库，因此存储之上的模块都不会指名驱动导入：

```typescript
pragma(name: string): unknown;
query<T>(sql: string, ...parameters: unknown[]): T[];
run(sql: string, ...parameters: unknown[]): RunResult;
transaction<T>(work: () => T): T;

interface RunResult { changes: number; lastInsertRowid: number }
```

`RunResult` 是存储自身的类型而非任一驱动的类型，因为指名驱动的返回类型会让每个调用方都依赖于选了哪个驱动。

| 方面 | `node:sqlite` | `bun:sqlite` |
| --- | --- | --- |
| 打开 | `new Database(path, { readOnly })` | `new Database(path, { readonly })` |
| pragma | 无方法；读用 `query`，写用 `exec` | 无方法；读用 `query`，写用 `exec` |
| 事务 | 无方法；`savepoint` | `transaction(fn)` 可嵌套；亦可用 `savepoint` |
| FTS5 | 内置 | 内置 |

两个驱动都提供语义相同的 `prepare`、`exec` 与 `run`/`get`/`all`，返回无原型的行对象，`lastInsertRowid` 均为 number，因此表中只列本就互不一致的部分。

`transaction` 以 savepoint 实现，而不用驱动自带的事务方法，因为 savepoint 是两个驱动都接受的形式，且其嵌套语义符合持久性契约：内层失败只回滚内层工作，外层提交保持完整。调用方会嵌套事务——`AuditLog.record` 就在一个事务内执行变更——因此无法嵌套的形式不可用。

只读选项在两个驱动里拼写不同，且只有一个会拒绝未知键。`bun:sqlite` 抛出 `Misspelled option "readOnly" should be "readonly"`；`node:sqlite` 静默接受未知键并打开可写句柄。接受写入的只读打开会把备份导出变成写入者，因此每次打开都按各自驱动要求的拼写传入。

`pragma` 经 SQL 读写而非驱动方法，因为两个驱动都没有该方法，而 [storage §Layout and ownership](storage.zh.md#布局与所有权) 要求的取值本就是普通 pragma 语句。

类型声明只有一份。`node:sqlite` 由 `@types/node` 提供类型，工作区已安装；`bun:sqlite` 无任何类型提供方，在环境声明给出形状之前，`tsc` 报 `TS2307: Cannot find module 'bun:sqlite'`。该声明由存储自身持有，因此只陈述本存储用到的四个操作，而不复制运行时的整个接口面。

## 包内容

```text
ohara-<version>.tgz
├─ package.json          上述清单
├─ dist/                 已编译的宿主、CLI 与模块
│   └─ cli/
│       ├─ main.js       `ohara`
│       └─ invocation-entry.js   `_`
├─ app/dist/             宿主提供的已构建工作台
├─ docs/                 实现契约
├─ concepts.md           术语
├─ spec.md               技术规格
├─ README.md             系统是什么、安装与卸载
└─ DEVELOPING.md         构建、测试与契约约定
```

`src/` 不在其中。包携带编译产物，不携带其源文件。

## 构建流水线

```text
pnpm install
     │
     ├─ pnpm build                    tsc -p tsconfig.build.json  →  dist/
     ├─ pnpm build:app                vite build                  →  app/dist/
     ├─ pnpm pack                     prepack 执行前两者          →  ohara-<version>.tgz
     │
     └─ pnpm build:binary             bun build --compile         →  dist/ohara
```

`build:binary` 先执行两次构建，因为可执行文件要提供工作台：在 `app/dist/` 存在之前编译出的二进制不带资源。

## 独立二进制

```text
dist/ohara                 单个可执行文件，内嵌 Bun 运行时与模块
app/dist/                  可执行文件提供的资源，在其旁解析
```

编译归档不暴露真实目录，`import.meta.dirname` 在归档内解析、指向不存在的文件系统位置。可执行文件因此经 `process.execPath` 定位资源；该值在 `bun run` 下与编译后都是文件自身路径。CLI 在构造宿主之前解析该目录，npm 包与独立二进制因此都从存在的目录提供工作台，而不是按假定路径提供。

资源不内嵌进可执行文件。Pi 的二进制通道出于同样原因把主题、模板与图片拷贝到二进制旁，由此带来的后果在此同样成立：目录与可执行文件一同分发，分发中缺失资源目录即宿主无法提供的工作台。

## 桌面应用包

```text
O'Hara.app/Contents/
├─ MacOS/O'Hara                 Electron 外壳
└─ Resources/ohara/
   ├─ ohara                     宿主，Bun 编译的二进制
   └─ app/dist/                 工作台，宿主在其父目录旁解析
```

树只列 O'Hara 决定的部分，其余 bundle 结构归 electron-builder。

`Resources/ohara/ohara` 与独立二进制形态是同一个文件，`Resources/ohara/app/dist` 与 npm 包成员是同一份构建输出。外壳只负责窗口与原生能力，宿主仍以独立进程运行，数据库驱动因此仍是 `bun:sqlite`。

资源目录层级要同时满足两个读取方。宿主从可执行文件旁找 `app/dist`，见 [§独立二进制](#独立二进制)；外壳的固定来源处理器为窗口提供同一目录，见 [desktop-app §工作台来源](desktop-app.zh.md#工作台来源)。摊平为 `Resources/ohara/app-dist` 会同时打断两者：宿主照常启动却不提供工作台，窗口打开后处理器解析不到任何文档，两类错误都表现为界面空白而不是启动错误。

应用包的白名单与 npm 包不是同一份：npm 包随 `docs/` 与 `concepts.md` 分发实现契约，应用包不携带 `src/`、`tests/` 或 `docs/`。

macOS 上未做 Developer ID 签名与公证的包，需用户在系统设置中允许后才能打开。用户拒绝时表现为应用打不开，与缺少依赖不可区分。

## 入口可执行性

`bin` 目标的可运行性由两个来自不同环节的性质构成。

| 性质 | 来源 | 后果 |
| --- | --- | --- |
| 解释器 | 产出文件的首行 | 每个入口源文件以 `#!/usr/bin/env node` 开始 |
| 可执行位 | 打包器，作用于 `bin` 目标 | `npm pack` 与 `pnpm pack` 置 `0755` |

`tsc` 保留已有 shebang，且不置可执行位，无论源文件是 `0644` 还是 `0755`。打包器随后把 `bin` 字段命名的每个文件标为可执行，安装出的链接即指向它。两个入口都需在 TypeScript 源内写 shebang，且 `build` 都不需要 `chmod` 步骤。

首行为注释的文件在直接执行时被当作 shell 脚本。该失败属 shell 而非 Node：它把第一行形似路径的内容报为 `line 1: <path>: is a directory`，继续把余下 JavaScript 当作 shell 解析。

## 忽略文件与打包

版本控制与打包读不同的规则，嵌套忽略文件正是两者的交汇点。包根的 `.gitignore` 筛选 `files` 白名单可以命名的路径；包根之下的忽略文件被打包器读作该子树的打包规则，并覆盖 `files`。

当 `files` 写明 `app/dist` 而 `app/.gitignore` 含 `dist/` 时，打包产物含 `dist/` 而缺 `app/dist/`，装出的宿主因此不提供工作台。同一文件不含任何规则，或其旁有 `.npmignore` 时，已构建的工作台留在包内，`app/dist/` 仍不进入版本控制。

两个目录因此都被版本控制忽略、又都随包发布。`app/.gitignore` 承载 git 规则，`app/.npmignore` 是该子树的打包依据；后者不写任何排除，因为包内容由包根的 `files` 列表决定。
