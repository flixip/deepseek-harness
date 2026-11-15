// Parent-side catalog retirement: the live parent Session appends the display
// toggle, membership and the child Session stay untouched.

import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import SessionStore, { SessionId } from '@deepseek-ai/dsh-session'
import type { Session } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import type { SubagentRetireRequest } from '@deepseek-ai/dsh-subagent'
import { setChildRetired } from '../src/retire.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** Boot the live retirement stack; `live` fakes the Agent registry because retirement reads only child status. */
async function setup(live?: Record<string, { status: 'running' | 'idle' }>): Promise<Context> {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
  await mountWorkingDirectoryFixture(ctx)
  await ctx.plugin(SubagentRuntime)
  if (live !== undefined) {
    ctx.provide('agents', {
      get: (id: SessionId) => live[id],
    } as never)
  }
  return ctx
}

function request(
  parentSessionId: SessionId,
  childSessionId: string,
  retired = true,
): SubagentRetireRequest {
  return { parentSessionId, childSessionId: SessionId(childSessionId), retired }
}

/** Record one direct-child catalog fact without requiring a child Session. */
function catalogChild(parent: Session, childId: string): void {
  parent.append('subagent/catalog', {
    version: 0,
    childId: SessionId(childId),
    childCreatedAt: 1,
    mode: 'one-shot',
  })
}

function retiredIds(ctx: Context, parent: Session): SessionId[] {
  return ctx.sessionProjections.snapshot(parent, ['subagentRetirement']).values.subagentRetirement ?? []
}

describe('setChildRetired', () => {
  it('retires and restores a direct child on its live parent Session', async () => {
    const ctx = await setup()
    const parent = ctx.sessions.create(SessionId('parent'))
    catalogChild(parent, 'child')

    setChildRetired(ctx, request(parent.id, 'child'))
    expect(retiredIds(ctx, parent)).toEqual([SessionId('child')])
    expect(ctx.sessionProjections.snapshot(parent, ['subagentCatalog']).values.subagentCatalog)
      .toMatchObject([{ id: SessionId('child') }])

    setChildRetired(ctx, request(parent.id, 'child', false))
    expect(retiredIds(ctx, parent)).toEqual([])
    expect(parent.snapshotEvents().map(event => event.type))
      .toEqual(['subagent/catalog', 'subagent/retirement', 'subagent/retirement'])
  })

  it('refuses retirement when the Session store is absent', () => {
    const ctx = new Context()
    contexts.push(ctx)
    expect(() => { setChildRetired(ctx, request(SessionId('parent'), 'child')) })
      .toThrow(expect.objectContaining({ code: 'PERSISTENCE_UNAVAILABLE' }))
  })

  it('refuses retirement when the parent Session is not loaded', async () => {
    const ctx = await setup()
    expect(() => { setChildRetired(ctx, request(SessionId('absent-parent'), 'child')) })
      .toThrow(expect.objectContaining({ code: 'PARENT_NOT_ACTIVE' }))
  })

  it('refuses retirement when the child is outside the parent catalog', async () => {
    const ctx = await setup()
    const parent = ctx.sessions.create(SessionId('parent'))
    catalogChild(parent, 'known-child')
    expect(() => { setChildRetired(ctx, request(parent.id, 'stranger')) })
      .toThrow(expect.objectContaining({ code: 'NOT_A_DIRECT_CHILD' }))
    expect(retiredIds(ctx, parent)).toEqual([])
  })

  it('refuses retiring a running child while still allowing its restore', async () => {
    const ctx = await setup({ child: { status: 'running' } })
    const parent = ctx.sessions.create(SessionId('parent'))
    catalogChild(parent, 'child')

    expect(() => { setChildRetired(ctx, request(parent.id, 'child')) })
      .toThrow(expect.objectContaining({ code: 'CHILD_RUNNING' }))
    expect(() => { setChildRetired(ctx, request(parent.id, 'child', false)) }).not.toThrow()
    expect(retiredIds(ctx, parent)).toEqual([])
  })
})
