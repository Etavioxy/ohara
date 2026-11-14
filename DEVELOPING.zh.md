# 开发 O'Hara

如何构建、测试与检查本仓。系统是什么归 [README](README.zh.md)；契约归 [docs/](docs/)。

工具链要求见 [README §环境要求](README.zh.md#环境要求)。

## 构建

安装与构建见 [README §安装](README.zh.md#安装)。本节只写开发者在此之外要构建的东西。

应用包单独构建：

```bash
pnpm --filter @ohara/app build
```

## 检查

```bash
pnpm typecheck
pnpm test
```

`pnpm test` 运行全部套件。只跑一层：

```bash
pnpm test:unit
pnpm test:integration
pnpm test:e2e
```

`pnpm test:e2e` 针对临时数据根启动真实宿主进程，只替换模型 provider，因此剧本可重复且不产生费用。

应用包有自己的类型检查：

```bash
pnpm --filter @ohara/app typecheck
```

## 布局

```text
src/          宿主：会话、存储、控制、工具、递归
app/          共享应用包
tests/        单元、集成与端到端套件
docs/         实现契约
```

`src/` 与 `app/` 是同一工作区中的两个包。宿主绝不导入应用；应用经 HTTP 与 WebSocket 到达宿主。

## 新增契约

行为变更从拥有它的文档开始，不从代码开始。文档与代码不一致时，其中一个是错的，改动在两者一致前不算完成。

每份文档都有结构相同的 `.zh.md` 对应版本。两者一起改。

## 新增测试

测试在拥有该决策的接缝处替换决策源——模型响应、时钟、传输——绝不注入成品投影或组件内部状态。[docs/testing/AGENTS.md](docs/testing/AGENTS.md) 陈述规则；[docs/testing/verification.md](docs/testing/verification.zh.md) 记录各区域的检查确立了什么。

## 提交

用英文、祈使语气、带 Conventional Commits 前缀写提交信息。每个提交只做一件事；把改名与行为变更混在一起的提交是两个提交。
