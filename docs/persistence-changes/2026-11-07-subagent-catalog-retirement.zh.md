---
description: "记录持久化类型更改及其兼容性确认。"
kind: persistence-change
---

# 2026-11-07-subagent-catalog-retirement

[English](2026-11-07-subagent-catalog-retirement.md) | 中文

## 概述

新增父会话自有的 `subagent/retirement` 会话事件：每个直接子级一条 last-wins 开关，用于在目录列表中隐藏或恢复该子级。

## 目录

- [声明](#declaration)
- [兼容性](#compatibility)
- [验证](#verification)
- [开发备注](#dev-note)

<a id="declaration"></a>
## 声明

```yaml persistence-change
schemaVersion: 1
id: 2026-11-07-subagent-catalog-retirement
baseline: false
changes:
  - root: "event:subagent/retirement"
    previous: null
    after: "69e823a088c2ab256c463daa6ce02f6b5424738dd97b5c8dd96308e2850e8d5f"
    decision: same-version
```

<a id="compatibility"></a>
## 兼容性

早于该事件的读取方会拒绝该日志，除非信封标记为 ignorable，因为本构建把 `subagent/retirement` 视为必读的已知事件。在本构建内，该事实只影响列举可见性：目录成员关系、子会话本身和未折叠该事实的投影都不变，因此缺失该事实即表示子级继续展示。

<a id="verification"></a>
## 验证

pnpm exec vitest run packages/subagent/subagent/tests：515 个用例，退役投影、setCatalogChildRetired、setChildRetired 与 listChildren 过滤均通过。

<a id="dev-note"></a>
## 开发备注

无。
