# 应用设计体系

> - **本文档范围**——定义应用的视觉令牌、主题、字体、密度、键盘约定与无障碍；视图结构归 [app-workspace](app-workspace.zh.md)，组件行为归拥有各视图的文档。
> - **令牌优先于字面量**——硬编码颜色、尺寸或时长的组件是缺陷。
> - **两套主题，一种结构**——浅色与深色只在令牌取值上不同，布局与信息从不不同。
> - **状态可读**——连接、执行与选中状态不靠颜色单独区分。

术语遵循 [concepts.zh.md §App Workspace](../concepts.zh.md)。体系为 CSS-first：令牌是 `@theme` 中声明的自定义属性，组件直接消费，不生成配置文件。

## 主题

主题是一组命名的令牌值，不是一条代码路径。应用自带预设，并通过同一套 schema 接受用户定义的主题，因此自定义主题不是第二套机制。

```typescript
interface ThemeDefinition {
  themeId: string;
  name: string;
  version: number;
  appearance: "light" | "dark";
  tokens: Record<string, string>;
  extends?: string;
}
```

选择是三者之一：`system`、某个预设 id，或某个用户主题 id。`system` 跟随 `prefers-color-scheme`，无需刷新即可切换；它解析到同一族的浅色或深色预设，而不是第三套调色板。

| 令牌 | `warm-paper` | `deep-charcoal` |
| --- | --- | --- |
| `--color-canvas` | `#faf7f2` | `#16181a` |
| `--color-surface` | `#ffffff` | `#1e2124` |
| `--color-surface-raised` | `#f3efe8` | `#262a2e` |
| `--color-border` | `#e2dbd0` | `#33383d` |
| `--color-border-strong` | `#807c74` | `#72767a` |
| `--color-text` | `#1f1d1a` | `#eceae6` |
| `--color-text-muted` | `#6b6459` | `#a3a09a` |
| `--color-accent` | `#2f6b4f` | `#6fbf95` |
| `--color-accent-contrast` | `#ffffff` | `#101312` |
| `--color-focus` | `#2f6b4f` | `#8fd6b0` |
| `--color-danger` | `#a33a2c` | `#e08a7c` |
| `--color-warning` | `#8a5a12` | `#e0b062` |
| `--color-success` | `#2f6b4f` | `#6fbf95` |
| `--color-mark` | `#efe3c0` | `#3a3a20` |

强调色是克制的绿色，用于选中、焦点与主操作，不作为状态色。

标记色是命中文本的底色，其上读 `--color-text`。它只表示这一行命中了查询，不承载其他含义，因此也不是状态色；组件自行为命中上色，与其他自定颜色一样是缺陷。

## 状态色

连接与执行是两套独立刻度。

| 令牌 | 含义 |
| --- | --- |
| `--color-connection-live` | 套接字已认证并追平 |
| `--color-connection-degraded` | 重连或回放中 |
| `--color-connection-offline` | 无活动套接字 |
| `--color-exec-running` | 执行推进中 |
| `--color-exec-waiting` | 等待输入或已记录条件 |
| `--color-exec-stopped` | 被控制停止 |
| `--color-exec-failed` | 失败 |
| `--color-exec-completed` | 到达终态成功 |

每种状态同时由文字标签与形状或图标承载；颜色从不单独区分两种状态。`deriveViewModel` 为每个状态发布三个载体——`stateToken`、`stateLabel`、`stateShape`——组件渲染它拿到的结果，而不是自己挑颜色和措辞。表里未列名的状态（`ready`、`stopping`、`interrupted`）同样有载体：它们是存储会记录的状态，缺了载体的行会读作措辞为空的未知状态。`limited` 不在其列，因为它是调用结果而非执行状态——子调用撞到上限时，该执行仍是 `waiting`，上限显示在那个子调用身上。

## 字体

| 令牌 | 取值 | 用途 |
| --- | --- | --- |
| `--font-ui` | 系统 UI 字体栈 | 导航、控件、标签 |
| `--font-reading` | 衬线字体栈 | 长文正文：当前是记录的条目正文；文档与报告面按长文阅读时也用它 |
| `--font-mono` | 等宽字体栈 | 代码、标识符、diff |
| `--text-sm` | `0.8125rem` / 1.45 | 密集元数据 |
| `--text-base` | `0.9375rem` / 1.6 | 正文 |
| `--text-lg` | `1.125rem` / 1.5 | 章节标题 |
| `--text-xl` | `1.375rem` / 1.35 | 视图标题 |
| `--measure-reading` | `68ch` | 阅读行宽上限 |

阅读宽度是字符度量而非像素宽度，窗口变宽增加留白而不是拉长行。

字号是与密度独立的维度。密度改变间距与控件尺寸，字号改变文本大小；两者分别设置，互不覆盖。

```typescript
interface TextScalePreference {
  baseRem: number;   // 默认 0.9375，夹取到部署上下界
  ratio: number;     // 默认 1，夹取到部署上下界
}
```

正文、代码与界面标签按同一比例缩放，保持相对层级。默认值为 `0.9375rem` 基准与比例 `1`，与 `--text-base` 一致；它们是读者可以修改的起始值，不是固定限制。上下界属部署配置，此处不写固定数值；超出范围的值被夹紧而不是被接受。字号属于设备本地偏好：两台设备连接同一宿主时互不覆盖。

字号放大后正文仍按阅读度量换行，不产生横向滚动；控件随字号增长，不裁切标签。系统级文本缩放与用户字号同时生效时，按两者中较大的实际尺寸渲染，不重复相乘。

## 间距、圆角与层次

| 令牌 | 取值 |
| --- | --- |
| `--space-1` … `--space-8` | `0.25`、`0.5`、`0.75`、`1`、`1.5`、`2`、`3`、`4rem` |
| `--radius-sm` / `--radius-md` / `--radius-lg` | `0.25rem` / `0.5rem` / `0.75rem` |
| `--elevation-raised` | 一条边框加一层柔和阴影 |
| `--elevation-overlay` | 模态与浮层 |

密度是乘数而非第二套刻度：`comfortable` 设 `--density: 1`，`compact` 设 `--density: 0.85`，每个间距步进解析为 `calc(<基准> * var(--density))`。乘法只在步进内部发生一次，组件消费 `var(--space-n)` 而不再乘一次；再乘一次等于把偏好平方。内容不缩小到阅读度量或最小目标尺寸以下。

度量是区域可取的宽度，按区域命名而非按数字命名：

| 令牌 | 取值 | 用途 |
| --- | --- | --- |
| `--measure-rail` | `16rem` | 导航与执行栏 |
| `--measure-session` | `20rem` | 主显示旁的会话面 |
| `--measure-control` | `18rem` | 带标签控件按其测量的宽度：控件本身取下限，控件内的说明文字取上限 |

窄屏构成只在一个宽度上切换，决定它的是窗口宽度：窗口窄于 `64rem` 时，默认构成里的文档列收起；变宽后重新显示。外壳把这个宽度当作作用于窗口的媒体查询，所以「宽窗口里某个区域很窄」不属于这条规则描述的情形。数值只在这里命名一次，组件陈述的是条件。

浮层边界不是度量：它约束对话框可覆盖多少窗口，而不是区域有多宽。`--overlay-inline`（`72rem`）是首选宽度，`--overlay-inline-max`（`90vw`）是不得超出的比例，`--overlay-block-max`（`80vh`）是高度上限，`--overlay-body-block-max`（`70vh`）是滚动正文的上限。外壳自身高度是 `--viewport-block`（`100vh`）。硬编码宽度、高度或视口比例的组件是缺陷，但有两处例外，它们不是区域的尺寸：把内容从视觉上裁掉却仍让辅助技术读到的单像素裁剪，以及文档自身的 `min-height: 100%`。

## 动效

| 令牌 | 取值 |
| --- | --- |
| `--motion-fast` | `120ms` |
| `--motion-base` | `180ms` |
| `--motion-ease` | `cubic-bezier(0.2, 0, 0, 1)` |

在 `prefers-reduced-motion: reduce` 下，位移与尺寸过渡变为 `0ms`；透明度过渡可保留在 `120ms` 以内。流式文本不逐 token 动画。

## 键盘

| 快捷键 | 动作 |
| --- | --- |
| `Mod+K` | 命令面板 |
| `Mod+T` | 在聚焦区域新建 Tab |
| `Mod+W` | 关闭聚焦 Tab |
| `Mod+\` | 向右拆分聚焦区域 |
| `Mod+Shift+\` | 向下拆分聚焦区域 |
| `Mod+]` / `Mod+[` | 聚焦下一个／上一个区域 |
| `Mod+1` … `Mod+9` | 按位置选择 Tab |
| `Escape` | 关闭最上层浮层，然后清除选中 |

焦点始终可见，使用 `--color-focus`、2px 轮廓与 2px 偏移。Tab 顺序遵循区域内视觉顺序；一个区域是一个 Tab 停靠点，内部采用游走焦点。每个指针动作都有键盘等价物，每个快捷键都能在命令面板中查到。

## 无障碍

对比度与目标尺寸阈值取自 WCAG 2.2 的 AA 与标注处的 AAA；下列数字是这些阈值，不是本地选择。

- 正文对其表面达到 4.5:1；大字号与界面边界达到 3:1（WCAG 1.4.3 AA）。
- 交互目标至少 24×24 CSS 像素（WCAG 2.5.8 AA），`comfortable` 密度下为 44×44（WCAG 2.5.5 AAA）。
- 连接与执行变化通过礼貌级实时区域播报；流式 token 不播报。
- 焦点不会被困在模态之外，模态关闭后焦点回到打开它的控件。
- 文本放大到 200% 不丢失内容，正文不出现横向滚动（WCAG 1.4.4 AA）。

## 组件互操作

每个交互组件消费同一套状态令牌，并暴露相同状态：`default`、`hover`、`active`、`focus-visible`、`selected`、`disabled`、`invalid`。自定义颜色、圆角或时长的组件是缺陷。浮层、菜单与对话框共用一套层次刻度，堆叠顺序由令牌决定，而非各组件自设 `z-index`。

## 验证

对比度由上述令牌对计算得出，不从截图取样：`tests/unit/web/contrast.test.ts` 从样式表读出调色板，把每个令牌换算成 WCAG 相对亮度，并按下列阈值逐对校验，浅深两套调色板各一遍。浮层焦点返回、密度与主题切换在浏览器之下的层检查；纯键盘遍历至今没有任何检查（区域不是一个 tab stop）；减弱动效是一条按样式表本身断言的规则，而浏览器通道为求截图稳定把该偏好固定为 `reduce`，因此观测不到相反的一侧。能证明前三项的那条浏览器通道尚未写出，因此本节陈述的是契约而非通过的浏览器检查——各自今天在哪里被观测，见 [verification](testing/verification.zh.md)。
