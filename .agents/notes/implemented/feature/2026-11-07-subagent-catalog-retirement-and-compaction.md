# Agent Note: Retire and compact subagents from the parent

Status: implemented

English | [中文](2026-11-07-subagent-catalog-retirement-and-compaction.zh.md)

## Problem

A parent's `subagent/catalog` is append-only and no fact removes a child, so the Web subagent dropdown grows for the life of the Session. Nothing in the catalog, the tools, or the GUI hides a finished child: the workspace tree excludes `origin === 'subagent'` rows entirely, and archiving a child Session would not change the parent's catalog view. Users asked for a way to clear the list, and the model-side `list_agents` reported the same unbounded set.

Compaction was unreachable for a child. Automatic pressure compaction runs for every Agent, but its default threshold is 80% of the routed model's context window, so it rarely fires, and the human `/compact` command never reached a child: the Gateway resolves the `agent` parameter of every command Remote through the ordinary Session controller, which refuses `origin === 'subagent'` Sessions with `session/agent-busy`. The client therefore returns an empty command catalog for child Sessions, and a child Session has no other compaction entry point.

## Decision

Retirement is a parent-owned, last-wins toggle rather than a deletion. A parent appends `subagent/retirement` (`{ version: 0, childId, retired }`), and the `subagentRetirement` projection folds the facts into the currently retired child ids. Child membership, the child's own Session, and every projection that does not fold the fact stay unchanged, so restoring appends the opposite toggle and needs no new membership event. Readers that list children (`listChildren`, and through it `list_descendants` and the model-facing `list_agents`) omit retired ids; the Web dropdown omits them unless its show-retired toggle is on.

The toggle is written to the **direct parent's** Session log, so `subagents.setRetired` addresses that parent. Only the live Session object can append, so a parent that is not loaded refuses with `subagent/parent-inactive`; a nested child whose direct parent is an inactive child Session therefore cannot be retired from a deep row until that parent is opened. Retiring a child inside an open turn is refused because hiding work in progress removes the row a human needs.

Child compaction is a child-addressed Remote on the subagent surface, because that surface owns child Agents and the ordinary Session controller never resumes one. `subagents.compact` takes only the child id: a cold continuable child is first restored under its live tree root by the same materialization path a delivery uses, and the Host then runs the child composition's own `/compact` command for that exact Agent. The command registry resolves the definition through the Agent's scope chain even though every Remote command lookup refuses subagent-owned Sessions, so the child Session records the same `command/run` → `command/done` pair a root Session records and the chat renders the running card, the correlated checkpoint, and the settlement from that log. A composition that mounts no `/compact` command is refused with `subagent/compaction-unavailable` instead of borrowing another backend. A child that is not idle is refused with `subagent/child-running`, since manual compaction requires an idle Agent. The restored activation keeps its capacity slot until the tree drains, so compacting many cold children competes with `maxActiveSubagents`. The child composer's `/` menu is the only manual entry point, and it carries no client-side status: the transcript owns progress and outcome.

## Alternatives considered

**Hide through Workspace archival.** Reusing `archiveSession` needs a filter in the subagent dropdown and a restore surface, because subagent children have no workspace row and no archived list to return from. It also conflates "stop waking this tree" with "stop listing this child".

**A separate management panel.** A plugin-rendered list could hide rows it owns, but the core dropdown would keep growing, which is the reported problem.

**Lower the compaction threshold and send a blank message.** The threshold is resolved once from plugin configuration, so making it per-child needs a runtime setter; a blank prompt is a real turn (the ordinary Session path even treats it as a retry), so the child would act before the threshold returns to normal; and the "compact, then restore" ordering has no settlement point to wait on.

**Offer every command to child Sessions.** The refusal is not about recursion depth; it protects child composition from commands such as model, preset, and export, and the Gateway cannot resolve a child Agent through that lookup at all.

## Consequences

`list_agents` no longer reports retired children, and the dropdown hides them behind one toggle per menu. Retirement is durable, reversible, and costs one small event per toggle. Deep rows inherit the live-parent requirement.

Compacting a cold child makes it resident and consumes one capacity slot; the alternative of resuming, compacting, and disposing was rejected for now because it discards the runtime the user just restored.

## Testing

`pnpm exec vitest run packages/subagent/subagent/tests` covers the retirement fold, the toggle writer, the four refusals, the listing filter, and every child-compaction refusal and receipt. The client suite covers hidden-by-default rows, the show toggle, both catalog actions, the child-only `/compact` menu entry, and its composer refusal notices.
