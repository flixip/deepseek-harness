# Agent Note: 从父会话退役并压缩子代理

Status: implemented

[English](2026-11-07-subagent-catalog-retirement-and-compaction.md) | 中文

## Problem

父会话的 `subagent/catalog` 只增不减，没有任何事实能移除一个子级，所以 Web 的子代理下拉会随会话寿命无限变长。目录、工具、GUI 三处都没有隐藏已完成子级的办法：工作区树完全排除 `origin === 'subagent'` 的行，归档子会话也不会改变父级的目录视图。用户要求能把列表清掉，模型侧的 `list_agents` 同样在报这份无界集合。

子代理也够不到压缩。自动阈值压缩对所有 Agent 生效，但默认阈值是路由模型上下文窗口的 80%，很少触发；而人类的 `/compact` 命令从来到不了子会话：网关解析每个命令 Remote 的 `agent` 参数时走普通 Session controller，它对 `origin === 'subagent'` 的会话一律以 `session/agent-busy` 拒绝。于是客户端对子会话返回空命令目录，而子会话没有别的压缩入口。

## Decision

退役是父级自有的 last-wins 开关，不是删除。父会话追加 `subagent/retirement`（`{ version: 0, childId, retired }`），`subagentRetirement` 投影把事实折叠成当前已退役的子级 id。子级成员关系、子级自己的 Session，以及不折叠该事实的投影全部不变，所以恢复只需追加相反的开关，不需要新的成员事件。列举子级的读取方（`listChildren`，以及经它的 `list_descendants` 和模型可见的 `list_agents`）省略已退役 id；Web 下拉默认省略，除非打开「显示已移除」开关。

开关写进**直接父会话**的日志，因此 `subagents.setRetired` 以该父会话寻址。只有活跃的 Session 对象能追加，所以未加载的父会话以 `subagent/parent-inactive` 拒绝；直接父级是未激活子会话的孙级，在打开该父级之前无法从深层行退役。对处在打开回合中的子级退役会被拒绝，因为隐藏进行中的工作会移除人需要看到的那一行。

子代理压缩是 subagent 面上的按子会话寻址 Remote，因为该面拥有子 Agent，而普通 Session controller 从不恢复子会话。`subagents.compact` 只收子会话 id：冷的可继续子级先由投递使用的同一条物化路径在其活跃树根下恢复，然后由 Host 对这个确切的 Agent 执行子级组合自己的 `/compact` 命令。命令注册表沿 Agent 的作用域链解析到该定义，尽管所有 Remote 命令查询都会拒绝子代理拥有的会话，因此子会话记录了与根会话相同的 `command/run` → `command/done` 对，聊天界面再从这份日志渲染正在压缩卡片、关联的检查点和结算文案。组合里没挂 `/compact` 命令的子级以 `subagent/compaction-unavailable` 拒绝，而不是借用另一套后端。非 idle 的子级以 `subagent/child-running` 拒绝，因为手动压缩要求 Agent 空闲。恢复出来的激活会一直占着容量槽直到树清空，所以压缩大量冷子级会与 `maxActiveSubagents` 竞争。子级输入框的 `/` 菜单是唯一的手动入口，且不带客户端状态：进度与结果由对话流承载。

## Alternatives considered

**借工作区归档来隐藏。** 复用 `archiveSession` 需要在子代理下拉里加过滤，还要有恢复入口，因为子代理没有工作区行、也没有归档列表可回。它还会把「别再唤醒这棵树」和「别再列出这个子级」混为一谈。

**另做一个管理面板。** 插件渲染的列表可以隐藏它自己拥有的行，但核心下拉仍会继续变长，而那正是被报告的问题。

**调低压缩阈值再发一条空白消息。** 阈值只在插件配置解析一次，做成按子级可调需要运行时 setter；空白提示是一个真实回合（普通 Session 路径甚至把它当作 retry），子级会在阈值恢复前先动手；而「压完再把阈值调回」没有可等待的结算点。

**把全部命令开放给子会话。** 这条拒绝与递归深度无关；它保护的是子会话的模型、预设、导出等组合，而且网关那套 lookup 根本解析不到子 Agent。

## Consequences

`list_agents` 不再报告已退役子级，下拉把它们藏在每个菜单一个开关后面。退役是持久的、可逆的，每次开关只花一个很小的事件。深层行继承「父会话必须活跃」这一限制。

压缩冷子级会让它变成驻留，并占一个容量槽；「恢复、压缩、再释放」的替代方案暂被否决，因为它会丢掉用户刚刚恢复出来的运行时。

## Testing

`pnpm exec vitest run packages/subagent/subagent/tests` 覆盖退役折叠、开关写入、四种拒绝、列举过滤，以及子级压缩的每种拒绝与回执。客户端套件覆盖默认隐藏、显示开关、两个目录动作、只对子级出现的 `/compact` 菜单入口，以及它输入框里的拒绝提示。
