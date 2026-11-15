import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import SessionStore from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import {
  SessionLogOffset,
  SessionSeq,
  SESSION_FORMAT_VERSION,
  SessionId,
} from '@deepseek-ai/dsh-session'
import type { SessionEvent, SessionHeader } from '@deepseek-ai/dsh-session'
import {
  catalogNames,
  establishExternalCatalogChild,
  setCatalogChildRetired,
  subagentCatalogProjectionDefinition,
  subagentRetirementProjectionDefinition,
} from '../src/catalog.ts'
import type { SubagentCatalogState, SubagentRetirementState } from '../src/catalog.ts'

const header: SessionHeader = {
  version: SESSION_FORMAT_VERSION,
  id: SessionId('catalog-parent'),
  createdAt: 0,
  isSeeded: false,
}

/** Fold one event list through the pure definition, as the registry does for a log. */
function fold(events: readonly SessionEvent[]): SubagentCatalogState {
  let state = subagentCatalogProjectionDefinition.init(header, SessionLogOffset(0))
  for (const event of events) state = subagentCatalogProjectionDefinition.apply(state, event)
  return state
}

function fact(
  seq: number,
  childId: string,
  childCreatedAt: number,
  descriptor:
    | { readonly mode: 'one-shot'; readonly label?: string }
    | { readonly mode: 'continuable'; readonly label: string },
): SessionEvent<'subagent/catalog'> {
  return {
    type: 'subagent/catalog',
    seq: SessionSeq(seq),
    time: 0,
    data: {
      version: 0,
      childId: SessionId(childId),
      childCreatedAt,
      ...descriptor,
    },
  }
}

function retirement(
  seq: number,
  childId: string,
  retired: boolean,
): SessionEvent<'subagent/retirement'> {
  return {
    type: 'subagent/retirement',
    seq: SessionSeq(seq),
    time: 0,
    data: { version: 0, childId: SessionId(childId), retired },
  }
}

/** Fold retirement facts as the registry does, with an optional inherited fork prefix length. */
function foldRetirement(
  events: readonly SessionEvent[],
  inheritedEventCount = 0,
): SubagentRetirementState {
  let state = subagentRetirementProjectionDefinition.init(header, SessionLogOffset(inheritedEventCount))
  for (const event of events) state = subagentRetirementProjectionDefinition.apply(state, event)
  return state
}

describe('subagent catalog projection', () => {
  it('records an external child once with its label and creation time', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      const parent = ctx.sessions.create(header.id)
      const before = Date.now()
      establishExternalCatalogChild(parent, SessionId('external'), 'External work', 'agent-1')
      const events = parent.snapshotEvents()
      expect(events).toHaveLength(1)
      expect(events[0]).toMatchObject({
        type: 'subagent/catalog',
        data: { version: 3, childId: 'external', mode: 'external', label: 'External work', name: 'agent-1' },
      })
      const entries = subagentCatalogProjectionDefinition.wire.view(fold(events))
      expect(entries).toHaveLength(1)
      expect(entries[0]!.createdAt).toBeGreaterThanOrEqual(before)
      expect(entries[0]!.createdAt).toBeLessThanOrEqual(Date.now())
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('publishes detached catalog views and changes only for new own facts', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.sessionProjections.register(subagentCatalogProjectionDefinition)
      const parent = ctx.sessions.create(header.id)
      const changes = vi.fn()
      ctx.sessionProjections.onChanged(changes)
      expect(ctx.sessionProjections.snapshot(parent).values.subagentCatalog).toEqual([])

      parent.append('subagent/catalog', fact(0, 'first', 1, { mode: 'one-shot' }).data)
      const first = ctx.sessionProjections.snapshot(parent)
      expect(first.values.subagentCatalog).toEqual([
        { id: SessionId('first'), createdAt: 1, mode: 'one-shot' },
      ])
      changes.mockClear()
      parent.append('session/title', { title: 'Parent', messageSeqs: [], source: { kind: 'user' } })
      expect(changes).not.toHaveBeenCalled()
      parent.append('subagent/catalog', fact(2, 'second', 2, { mode: 'continuable', label: 'Next' }).data)
      expect(changes).toHaveBeenCalledOnce()
      expect(first.values.subagentCatalog).toHaveLength(1)
      const second = ctx.sessionProjections.snapshot(parent)
      expect(second.values.subagentCatalog).toHaveLength(2)
      second.values.subagentCatalog?.pop()
      expect(ctx.sessionProjections.snapshot(parent).values.subagentCatalog).toHaveLength(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('preserves event order across chunk rollover and checkpoint restoration', () => {
    const first = fold(Array.from({ length: 64 }, (_, i) =>
      fact(i, `child-${i}`, 130 - i, { mode: 'one-shot' })))
    const checkpoint = JSON.stringify(first)
    let state = first
    for (let i = 64; i < 130; i += 1) {
      state = subagentCatalogProjectionDefinition.apply(
        state, fact(i, `child-${i}`, 130 - i, { mode: 'one-shot' }),
      )
    }
    const restored = subagentCatalogProjectionDefinition.stateSchema.parse(
      JSON.parse(JSON.stringify(state)),
    )

    expect(JSON.stringify(first)).toBe(checkpoint)
    expect(subagentCatalogProjectionDefinition.wire.view(first)).toHaveLength(64)
    expect(subagentCatalogProjectionDefinition.wire.view(restored).map(entry => entry.id))
      .toEqual(Array.from({ length: 130 }, (_, i) => SessionId(`child-${i}`)))
  })

  it.each([0, 1] as const)('reads known catalog modes at payload version %s', (version) => {
    const events: SessionEvent[] = [
      { type: 'subagent/catalog', seq: SessionSeq(0), time: 0,
        data: { version, childId: SessionId('once'), childCreatedAt: 1, mode: 'one-shot' } },
      { type: 'subagent/catalog', seq: SessionSeq(1), time: 0,
        data: { version, childId: SessionId('ongoing'), childCreatedAt: 2, mode: 'continuable', label: 'child' } },
    ]
    expect(subagentCatalogProjectionDefinition.wire.view(fold(events))).toEqual([
      { id: SessionId('once'), createdAt: 1, mode: 'one-shot' },
      { id: SessionId('ongoing'), createdAt: 2, mode: 'continuable', label: 'child' },
    ])
  })

  it('validates recursive chunk state and materializes every label variant in event order', () => {
    const events: SessionEvent[] = [
      fact(0, 'child-b', 1, { mode: 'one-shot' }),
      fact(1, 'child-a', 1, { mode: 'one-shot', label: 'once' }),
      fact(2, 'child-d', 3, { mode: 'continuable', label: 'later' }),
      { type: 'subagent/catalog', seq: SessionSeq(3), time: 0,
        data: { version: 1, childId: SessionId('unreadable'), childCreatedAt: 4, mode: 'unknown' } },
    ]
    const state = fold(events)

    expect(subagentCatalogProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state))))
      .toEqual(state)
    const view = subagentCatalogProjectionDefinition.wire.view(state)
    expect(subagentCatalogProjectionDefinition.wire.viewSchema.parse(JSON.parse(JSON.stringify(view)))).toEqual(view)
    expect(() => subagentCatalogProjectionDefinition.wire.viewSchema.parse([
      { id: 'bad', createdAt: 1, mode: 'continuable' },
    ])).toThrow()
    expect(view).toEqual([
      { id: SessionId('child-b'), createdAt: 1, mode: 'one-shot' },
      { id: SessionId('child-a'), createdAt: 1, mode: 'one-shot', label: 'once' },
      { id: SessionId('child-d'), createdAt: 3, mode: 'continuable', label: 'later' },
      { id: SessionId('unreadable'), createdAt: 4, mode: 'unknown' },
    ])
  })

  it('ignores unrelated and inherited events without changing state', () => {
    const seededHeader = { ...header, isSeeded: true }
    const initial = subagentCatalogProjectionDefinition.init(seededHeader, SessionLogOffset(2))
    const unrelated = subagentCatalogProjectionDefinition.apply(initial, {
      type: 'turn/start', seq: SessionSeq(2), time: 0, data: { turn: 1 },
    })
    const inherited = subagentCatalogProjectionDefinition.apply(
      unrelated,
      fact(1, 'inherited', 1, { mode: 'one-shot' }),
    )

    expect(unrelated).toBe(initial)
    expect(inherited).toBe(initial)
  })

  it.each([
    { version: 0, childId: 'child', childCreatedAt: 0, mode: 'unknown' },
    { version: 1, childId: 'child', childCreatedAt: 0, mode: 'unknown', external: true },
    { version: 1, childId: 'child', childCreatedAt: 0, mode: 'continuable', label: 'child', external: true },
    { version: 1, childId: 'child', childCreatedAt: 0, mode: 'one-shot', external: true },
    { version: 2, childId: 'child', childCreatedAt: 0, mode: 'external', external: true },
    { version: 0, childId: 'child', childCreatedAt: 0, mode: 'external' },
    { version: 1, childId: 'child', childCreatedAt: 0, mode: 'external' },
    { version: 2, childId: 'child', childCreatedAt: 0, mode: 'one-shot' },
    { version: 2, childId: 'child', childCreatedAt: 0, mode: 'unknown' },
    { version: 9, childId: 'child', childCreatedAt: 0, mode: 'one-shot' },
    { version: 0, childId: 'child', childCreatedAt: 0, mode: 'continuable' },
    { version: 0, childId: 'child', childCreatedAt: -1, mode: 'one-shot' },
    { version: 3, childId: 'child', childCreatedAt: 0, mode: 'continuable', label: 'child' },
    { version: 3, childId: 'child', childCreatedAt: 0, mode: 'continuable', label: 'child', name: 'lead' },
    { version: 3, childId: 'child', childCreatedAt: 0, mode: 'continuable', label: 'child', name: 'Reviewer' },
    { version: 3, childId: 'child', childCreatedAt: 0, mode: 'one-shot', name: 'reviewer' },
    { version: 3, childId: 'child', childCreatedAt: 0, mode: 'unknown', name: 'reviewer' },
    { version: 2, childId: 'child', childCreatedAt: 0, mode: 'external', name: 'reviewer' },
    { version: 0, childId: 'child', childCreatedAt: 0, mode: 'continuable', label: 'child', name: 'reviewer' },
  ])('refuses to restore a catalog containing an invalid fact: %j', async (data) => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.sessionProjections.register(subagentCatalogProjectionDefinition)
      const events = [
        fact(0, 'valid-child', 0, { mode: 'one-shot' }),
        { type: 'subagent/catalog', seq: SessionSeq(1), time: 0, data } as unknown as SessionEvent,
      ]
      expect(() => ctx.sessionProjections.restore({}, events, SessionLogOffset(0), header, SessionLogOffset(0))).toThrow(z.ZodError)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})


describe('external catalog membership', () => {
  it('restores external leaves alongside local and unknown children', () => {
    const entry: SessionEvent<'subagent/catalog'> = {
      type: 'subagent/catalog', seq: SessionSeq(0), time: 0,
      data: { version: 2, childId: SessionId('external'), childCreatedAt: 1, mode: 'external', label: 'Review' },
    }
    const unknown: SessionEvent<'subagent/catalog'> = {
      type: 'subagent/catalog', seq: SessionSeq(3), time: 0,
      data: { version: 1, childId: SessionId('unreadable'), childCreatedAt: 3, mode: 'unknown' },
    }
    const state = fold([entry, fact(1, 'local', 2, { mode: 'continuable', label: 'Implement' }), unknown])
    const restored = subagentCatalogProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state)))
    expect(subagentCatalogProjectionDefinition.wire.view(restored)).toEqual([
      { id: SessionId('external'), createdAt: 1, mode: 'external', label: 'Review' },
      { id: SessionId('local'), createdAt: 2, mode: 'continuable', label: 'Implement' },
      { id: SessionId('unreadable'), createdAt: 3, mode: 'unknown' },
    ])
    expect(subagentCatalogProjectionDefinition.wire.view(fold([entry]))[0]).toMatchObject({ mode: 'external' })
    const view = subagentCatalogProjectionDefinition.wire.view(restored)
    expect(subagentCatalogProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
    expect(subagentCatalogProjectionDefinition.wire.viewSchema.safeParse([{ id: 'external', createdAt: 1, mode: 'external', external: true }]).success).toBe(false)
  })
})

describe('named catalog membership', () => {
  it('reuses version-6 unnamed checkpoints and folds only the named suffix', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionProjectionRegistry)
      const apply = vi.fn(subagentCatalogProjectionDefinition.apply)
      await ctx.sessionProjections.register({ ...subagentCatalogProjectionDefinition, apply })
      const historical: SessionEvent<'subagent/catalog'>[] = [
        fact(0, 'legacy-local', 1, { mode: 'continuable', label: 'Legacy' }),
        { type: 'subagent/catalog', seq: SessionSeq(1), time: 0,
          data: { version: 1, childId: SessionId('legacy-unknown'), childCreatedAt: 2, mode: 'unknown' } },
        { type: 'subagent/catalog', seq: SessionSeq(2), time: 0,
          data: { version: 2, childId: SessionId('legacy-external'), childCreatedAt: 3, mode: 'external' } },
      ]
      const suffix: SessionEvent<'subagent/catalog'>[] = [
        { type: 'subagent/catalog', seq: SessionSeq(3), time: 0,
          data: { version: 3, childId: SessionId('reviewer'), childCreatedAt: 4,
            mode: 'continuable', label: 'Review', name: 'reviewer' } },
        { type: 'subagent/catalog', seq: SessionSeq(4), time: 0,
          data: { version: 3, childId: SessionId('auditor'), childCreatedAt: 5, mode: 'external', name: 'auditor' } },
      ]
      const checkpoint = { subagentCatalog: { ver: 6, seq: SessionSeq(2), val: {
        inheritedEventCount: 0, head: { values: historical.map(event => event.data) },
      } } }
      expect(ctx.sessionProjections.restoreFloor(checkpoint)).toBe(2)
      expect(ctx.sessionProjections.viewCheckpoint(checkpoint).subagentCatalog).toEqual([
        { id: 'legacy-local', createdAt: 1, mode: 'continuable', label: 'Legacy' },
        { id: 'legacy-unknown', createdAt: 2, mode: 'unknown' },
        { id: 'legacy-external', createdAt: 3, mode: 'external' },
      ])
      expect(apply).not.toHaveBeenCalled()
      const restored = ctx.sessionProjections.restore(checkpoint, suffix, SessionLogOffset(3), header, SessionLogOffset(0))
      expect(apply.mock.calls.map(([, event]) => event)).toEqual(suffix)
      const full = ctx.sessionProjections.restore({}, [...historical, ...suffix], SessionLogOffset(0), header, SessionLogOffset(0))
      expect(restored).toEqual(full)
      expect(restored.checkpoint['subagentCatalog']!.ver).toBe(6)
      expect(restored.snapshot.values.subagentCatalog?.map(entry => 'name' in entry ? entry.name : undefined))
        .toEqual([undefined, undefined, undefined, 'reviewer', 'auditor'])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('restores version-3 names beside unnamed historical children', () => {
    const named: SessionEvent<'subagent/catalog'>[] = [
      { type: 'subagent/catalog', seq: SessionSeq(1), time: 0,
        data: { version: 3, childId: SessionId('reviewer'), childCreatedAt: 2, mode: 'continuable', label: 'Review', name: 'reviewer' } },
      { type: 'subagent/catalog', seq: SessionSeq(2), time: 0,
        data: { version: 3, childId: SessionId('auditor'), childCreatedAt: 3, mode: 'external', label: 'Audit', name: 'auditor' } },
    ]
    const state = fold([fact(0, 'historical', 1, { mode: 'continuable', label: 'Old work' }), ...named])
    const view = subagentCatalogProjectionDefinition.wire.view(
      subagentCatalogProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state))),
    )
    expect(view).toEqual([
      { id: SessionId('historical'), createdAt: 1, mode: 'continuable', label: 'Old work' },
      { id: SessionId('reviewer'), createdAt: 2, mode: 'continuable', label: 'Review', name: 'reviewer' },
      { id: SessionId('auditor'), createdAt: 3, mode: 'external', label: 'Audit', name: 'auditor' },
    ])
    expect(subagentCatalogProjectionDefinition.wire.viewSchema.parse(view)).toEqual(view)
    expect(subagentCatalogProjectionDefinition.wire.viewSchema.safeParse([{ ...view[1], name: 'Bad name' }]).success).toBe(false)
    expect(catalogNames(view)).toEqual(new Set(['reviewer', 'auditor']))
  })
})

describe('subagent retirement projection', () => {
  it('hides a retired child and restores it with the opposite fact', () => {
    const hide = retirement(0, 'child', true)
    expect(subagentRetirementProjectionDefinition.wire.view(foldRetirement([hide])))
      .toEqual([SessionId('child')])
    expect(subagentRetirementProjectionDefinition.wire.view(foldRetirement([hide, retirement(1, 'child', false)])))
      .toEqual([])
    expect(subagentRetirementProjectionDefinition.wire.view(foldRetirement([retirement(0, 'child', false)])))
      .toEqual([])
    const state = foldRetirement([hide])
    expect(subagentRetirementProjectionDefinition.stateSchema.parse(JSON.parse(JSON.stringify(state))))
      .toEqual(state)
    expect(subagentRetirementProjectionDefinition.wire.viewSchema.parse(['child']))
      .toEqual([SessionId('child')])
    expect(subagentRetirementProjectionDefinition.stateVersion).toBe(1)
  })

  it('orders two children by the toggle that last retired each', () => {
    const events = [
      retirement(0, 'alpha', true),
      retirement(1, 'beta', true),
      retirement(2, 'alpha', false),
      retirement(3, 'alpha', true),
    ]
    expect(subagentRetirementProjectionDefinition.wire.view(foldRetirement(events)))
      .toEqual([SessionId('beta'), SessionId('alpha')])
  })

  it('ignores facts below the inherited count and unrelated events', () => {
    const initial = subagentRetirementProjectionDefinition.init(header, SessionLogOffset(2))
    expect(subagentRetirementProjectionDefinition.apply(initial, retirement(1, 'inherited', true)))
      .toBe(initial)
    expect(subagentRetirementProjectionDefinition.apply(initial, {
      type: 'turn/start', seq: SessionSeq(2), time: 0, data: { turn: 1 },
    })).toBe(initial)
  })

  it('ignores retirement facts inherited from a forked ancestor', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.sessionProjections.register(subagentRetirementProjectionDefinition)
      const ancestor = ctx.sessions.create(SessionId('retirement-ancestor'))
      ancestor.append('turn/start', { turn: 1 })
      setCatalogChildRetired(ancestor, SessionId('inherited-child'), true)
      ancestor.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      const fork = ctx.sessions.fork(ancestor, undefined, SessionId('retirement-fork'))

      expect(ctx.sessionProjections.snapshot(fork, ['subagentRetirement']).values.subagentRetirement)
        .toEqual([])
      setCatalogChildRetired(fork, SessionId('own-child'), true)
      expect(ctx.sessionProjections.snapshot(fork, ['subagentRetirement']).values.subagentRetirement)
        .toEqual([SessionId('own-child')])
      expect(ctx.sessionProjections.snapshot(ancestor, ['subagentRetirement']).values.subagentRetirement)
        .toEqual([SessionId('inherited-child')])
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('appends one durable retirement fact per toggle', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SessionStore)
      const parent = ctx.sessions.create(header.id)
      setCatalogChildRetired(parent, SessionId('child'), true)
      setCatalogChildRetired(parent, SessionId('child'), false)
      const events = parent.snapshotEvents()
      expect(events.map(event => event.seq)).toEqual([SessionSeq(0), SessionSeq(1)])
      expect(events.map(event => event.type)).toEqual(['subagent/retirement', 'subagent/retirement'])
      expect(events.map(event => event.data)).toEqual([
        { version: 0, childId: SessionId('child'), retired: true },
        { version: 0, childId: SessionId('child'), retired: false },
      ])
    } finally {
      await ctx.fiber.dispose()
    }
  })
})

