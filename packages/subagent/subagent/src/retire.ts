/**
 * Parent-side catalog retirement: which direct children stay in the parent's
 * durable catalog but stop appearing in catalog listings.
 *
 * @module @deepseek-ai/dsh-subagent/retire
 */

import type { Context } from '@deepseek-ai/cordis'
import { setCatalogChildRetired } from './catalog.ts'
import type { SubagentRetireRequest } from './control-types.ts'
import { SubagentError } from './error.ts'

/**
 * Toggle one direct child's catalog visibility on its live parent Session.
 *
 * Retirement is a display fact, not a deletion: the catalog membership and the
 * child's own Session stay untouched, so a later restore only appends the
 * opposite toggle. A running child is refused because hiding work in progress
 * would remove the row a human needs to see it.
 *
 * @param ctx - context carrying the Session store, projection registry, and Agent registry.
 * @param request - parent Session, direct child, and requested visibility.
 * @throws {SubagentError} `PARENT_NOT_ACTIVE` when the parent Session is not loaded,
 *   `NOT_A_DIRECT_CHILD` when the parent catalog does not contain the child,
 *   `CHILD_RUNNING` when a child in an open turn is retired,
 *   `PERSISTENCE_UNAVAILABLE` when the Session store is not composed.
 */
export function setChildRetired(ctx: Context, request: SubagentRetireRequest): void {
  const sessions = ctx.get('sessions')
  if (sessions === undefined) {
    throw new SubagentError(
      'subagent retirement requires the session store (load @deepseek-ai/dsh-session)',
      'PERSISTENCE_UNAVAILABLE',
    )
  }
  const parent = sessions.get(request.parentSessionId)
  if (parent === undefined) {
    throw new SubagentError(
      `subagent retirement requires the live parent Session "${request.parentSessionId}"`,
      'PARENT_NOT_ACTIVE',
    )
  }
  const catalog = ctx.sessionProjections.snapshot(parent, ['subagentCatalog']).values.subagentCatalog ?? []
  if (!catalog.some(entry => entry.id === request.childSessionId)) {
    throw new SubagentError(
      `"${request.childSessionId}" is not a direct child in the parent catalog`,
      'NOT_A_DIRECT_CHILD',
    )
  }
  if (request.retired && ctx.get('agents')?.get(request.childSessionId)?.status === 'running') {
    throw new SubagentError(
      `subagent "${request.childSessionId}" is running; retirement requires a settled child`,
      'CHILD_RUNNING',
    )
  }
  setCatalogChildRetired(parent, request.childSessionId, request.retired)
}
