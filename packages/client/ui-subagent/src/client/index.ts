/** Web subagent catalog, navigation, and addressed-session composer owner. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SubagentAddress } from '@deepseek-ai/dsh-subagent/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ComposerChainProps } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SubagentCatalogAction, SubagentHeaderLineage, type SubagentCatalogInjected, type SubagentCatalogActionInjected } from './SubagentHeaderLineage.tsx'
import {
  SubagentReadOnlyComposer, type SubagentReadOnlyMatch,
} from './SubagentReadOnlyComposer.tsx'
import { registerSidebarChat, subagentChatAddress } from './sidebar-chat/index.tsx'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-ui-commands/client'
import { IconArchiveOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type {} from '@deepseek-ai/dsh-api-remotes/client'
import type {} from '@deepseek-ai/dsh-subagent/remote'
import { en, ja, es, fr, de, ru, pt, NS, zh, type SubagentKey } from './locales.ts'
export type * from './slots.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Subagent catalog and read-only composer copy. */
    'subagent': SubagentKey
  }
}

export type {
  SubagentCatalogActionProps, SubagentCatalogInjected, SubagentCatalogActionInjected, SubagentHeaderLineageProps,
} from './SubagentHeaderLineage.tsx'
export type {
  SubagentReadOnlyComposerProps, SubagentReadOnlyMatch,
} from './SubagentReadOnlyComposer.tsx'

/** Required services for subagent presentation, navigation, and catalog retirement. */
export const inject = ['sessions', 'uiWorkspace', 'slots', 'locale', 'sidebarRight', 'remote', 'remote.subagents']

/**
 * Name the copy for one refused compaction.
 * @param code - Remote failure code from `subagents/compact`.
 * @returns the refusal dictionary key.
 */
function refusalKey(code: string): SubagentKey {
  switch (code) {
    case 'subagent/child-running': return 'compact.error.running'
    case 'subagent/not-resumable': return 'compact.error.notResumable'
    case 'subagent/compaction-unavailable': return 'compact.error.unavailable'
    default: return 'compact.error.failed'
  }
}

/** Claim the composer when the child mode does not allow follow-ups. */
function selectReadOnlySubagent(owner: ComposerChainProps): SubagentReadOnlyMatch | null {
  const subagent = owner.session?.subagent
  if (subagent === undefined || subagent === null) return null
  if (subagent.address.mode === 'unknown') return { reason: 'unknown' }
  if (subagent.address.mode === 'one-shot') return { reason: 'one-shot' }
  return null
}

/**
 * Client plugin body: register the subagent catalog and read-only composer seats.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, ja, es, fr, de, ru, pt }), 'ui-subagent: dictionaries')
  ctx.inject(['resources', 'sidebarRightTabs'], (scope) => {
    registerSidebarChat(scope, ctx.locale.bind(NS))
  })
  const catalogActions = (_parentSessionId: SessionId): SubagentCatalogInjected => ({
    openChild(address: SubagentAddress) {
      ctx.uiWorkspace.openSession(address)
    },
    openChildAside(address: SubagentAddress) {
      ctx.sidebarRight.openResource(subagentChatAddress(address), {
        kind: 'subagentchat',
        preferNewPane: true,
      })
    },
    refreshProjection(parentSessionId: SessionId) {
      void ctx.sessions.refreshProjections(parentSessionId)
    },
    async retireChild(parentSessionId, childSessionId, retired) {
      const result = await ctx.remote.subagents.setRetired({ parentSessionId, childSessionId, retired })
      if (result.ok) {
        void ctx.sessions.refreshProjections(parentSessionId)
        return undefined
      }
      switch (result.error.code) {
        case 'subagent/parent-inactive': return 'parent-inactive'
        case 'subagent/child-running': return 'child-running'
        case 'subagent/not-a-child': return 'not-a-child'
        default: return 'unavailable'
      }
    },
  })
  /**
   * Route one compaction refusal to the child composer that owns the entry.
   * Progress and settlement need no client state: the Host command writes them
   * into the child transcript.
   * @param sessionId - child Session whose composer reports the refusal.
   * @param key - localized refusal copy.
   */
  const reportCompactionRefusal = (sessionId: SessionId, key: SubagentKey): void => {
    const actx = ctx.sessions.scope(sessionId)
    if (actx === undefined) return
    actx.get('conversation')?.input.for(actx).notify('error', ctx.locale.bind(NS)(key))
  }

  /**
   * Compact one child through the Host, which runs the child's own `/compact`.
   * @param sessionId - addressed child Session.
   */
  const compactChild = (sessionId: SessionId): void => {
    void ctx.remote.subagents.compact(sessionId).then(
      (result) => {
        if (result.ok) return
        reportCompactionRefusal(sessionId, refusalKey(result.error.code))
      },
      () => { reportCompactionRefusal(sessionId, 'compact.error.failed') },
    )
  }
  const footerAvailable = {
    getSnapshot: () => ctx.slots.entries('conversation.session.header.actions.subagent.footer').length > 0,
    subscribe: (listener: () => void) => ctx.slots.subscribe('conversation.session.header.actions.subagent.footer', listener),
  }
  ctx.slots.inject(
    'conversation.session.header.lineage',
    () => ctx.slots.register({
      name: 'conversation.session.header.lineage',
      locale: NS,
      inject: catalogActions,
    }, SubagentHeaderLineage),
  )
  // The child conversation's own slash menu: the single manual compaction entry.
  // It addresses the Host RPC because Remote command lookups refuse subagent-owned
  // Sessions, and the child's composed `/compact` keeps the transcript lifecycle.
  // Availability gates it to children, so a root Session still resolves its Host
  // `/compact` with no name collision.
  ctx.inject(['commandUi'], (scope) => {
    scope.effect(() => scope.commandUi.register({
      name: 'compact',
      label: () => ctx.locale.bind(NS)('compact.action'),
      description: () => ctx.locale.bind(NS)('compact.description'),
      icon: IconArchiveOutlineRegular,
      available: session => ctx.sessions.subagentAddress(session.sessionId) !== undefined,
      ui: {
        kind: 'action',
        run: (session) => { compactChild(session.sessionId) },
      },
    }), 'ui-subagent: /compact contribution')
  })
  ctx.slots.inject(
    'conversation.session.header.actions',
    () => ctx.slots.register({
      name: 'conversation.session.header.actions',
      id: 'subagent-catalog',
      // Between the preset label (-10) and background tasks (20).
      order: 10,
      locale: NS,
      inject: (sessionId): SubagentCatalogActionInjected => ({
        ...catalogActions(sessionId), hooks: { footerAvailable },
      }),
      children: { 'conversation.session.header.actions.subagent.footer': { kind: 'list', scope: 'session' } },
    }, SubagentCatalogAction),
  )
  ctx.slots.inject(
    'conversation.composer',
    () => ctx.slots.register({
      name: 'conversation.composer',
      priority: -10,
      locale: NS,
      select: selectReadOnlySubagent,
    }, SubagentReadOnlyComposer),
  )
}
