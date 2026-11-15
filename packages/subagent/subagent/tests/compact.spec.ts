// Child compaction over a resident idle Agent: the composed `/compact` command
// resolution, the idleness refusal, and the receipt derived from its settlement.

import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import CommandRuntime from '@deepseek-ai/dsh-commands'
import { createScope } from '@deepseek-ai/dsh-scope'
import { Session, SessionId, SessionSeq } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SubagentRuntime from '@deepseek-ai/dsh-subagent'
import { bindSubagentActivation } from './manager-internals.ts'
import { mountWorkingDirectoryFixture } from './working-directory-fixture.ts'

const CHILD = SessionId('compact-child')
const ROOT = SessionId('compact-root')
const signal = new AbortController().signal

/** The settlement whose `sourceEventSeq` marks a real history replacement. */
const REPLACED = {
  kind: 'success' as const,
  text: 'Compacted 3 history items (~10 tokens).',
  sourceEventSeq: 7,
}

/** A fake Agent carrying only what residency and the idleness check read. */
function fakeAgent(ctx: Context, id: SessionId, status: 'idle' | 'running') {
  return { id, status, session: { seq: 0 }, ctx }
}

/**
 * Boot the runtime with an optional command registry and one resident child.
 * @param options - registry stand-in, `find` resolution, settlement producer, and the child's status; omit status for no residency.
 * @returns the runtime, the resident child, and the recorded command executions.
 */
async function bench(options: {
  registry?: boolean
  registered?: boolean
  settle?: (agent: unknown, line: string, signal: AbortSignal) => Promise<unknown>
  status?: 'idle' | 'running'
} = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountWorkingDirectoryFixture(ctx)
  if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
  ctx.provide('agents', { get: () => undefined, list: () => [] } as never)
  const execute = vi.fn(options.settle
    ?? (async () => ({ commandId: 'cmd-1', result: REPLACED })))
  if (options.registry !== false) {
    ctx.provide('commands', {
      find: () => options.registered === false ? undefined : { name: 'compact' },
      execute,
    } as never)
  }
  await ctx.plugin(SubagentRuntime)
  const child = options.status === undefined
    ? undefined
    : fakeAgent(ctx, CHILD, options.status)
  if (child !== undefined) {
    bindSubagentActivation(ctx, child as never, fakeAgent(ctx, ROOT, 'idle') as never)
  }
  return { ctx, subagents: ctx.subagents, child, execute }
}

describe('SubagentRuntime.compactChild', () => {
  it('refuses when the Host composes no command registry', async () => {
    const { subagents } = await bench({ registry: false, status: 'idle' })
    await expect(subagents.compactChild(CHILD, signal)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'COMPACTION_UNAVAILABLE',
    })
  })

  it('refuses when the child composition composes no /compact command', async () => {
    const { subagents, execute } = await bench({ registered: false, status: 'idle' })
    await expect(subagents.compactChild(CHILD, signal)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'COMPACTION_UNAVAILABLE',
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('refuses a child in an open turn without running the command', async () => {
    const { subagents, execute } = await bench({ status: 'running' })

    await expect(subagents.compactChild(CHILD, signal)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'CHILD_RUNNING',
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('runs the child composed command on the idle Agent and reports the replacement', async () => {
    const { subagents, child, execute } = await bench({ status: 'idle' })

    await expect(subagents.compactChild(CHILD, signal)).resolves.toEqual({ compacted: true })
    expect(execute).toHaveBeenCalledExactlyOnceWith(child, '/compact', [], signal)
  })

  it('reports nothing compacted when the command settles without a replacement', async () => {
    const { subagents } = await bench({
      settle: async () => ({
        commandId: 'cmd-2',
        result: { kind: 'success', text: 'No compactable history yet.' },
      }),
      status: 'idle',
    })

    await expect(subagents.compactChild(CHILD, signal)).resolves.toEqual({ compacted: false })
  })

  it('refuses when the command settles as an error', async () => {
    const text = 'Compaction is unavailable because this process has an active compaction, or the agent is not idle.'
    const { subagents } = await bench({
      settle: async () => ({ commandId: 'cmd-3', result: { kind: 'error', text } }),
      status: 'idle',
    })

    await expect(subagents.compactChild(CHILD, signal)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'COMPACTION_FAILED',
      message: text,
    })
  })

  it('refuses when the command disappears between resolution and execution', async () => {
    const { subagents } = await bench({ settle: async () => undefined, status: 'idle' })
    await expect(subagents.compactChild(CHILD, signal)).rejects.toMatchObject({
      name: 'SubagentError',
      code: 'COMPACTION_UNAVAILABLE',
    })
  })
})

describe('subagent compact Remote', () => {
  it('maps the absent command onto subagent/compaction-unavailable', async () => {
    const { subagents } = await bench({ registered: false, status: 'idle' })
    await expect(subagents.compact(CHILD, signal)).rejects.toMatchObject({
      code: 'subagent/compaction-unavailable',
      details: { childSessionId: CHILD },
    })
  })

  it('maps a running child onto subagent/child-running', async () => {
    const { subagents, execute } = await bench({ status: 'running' })

    await expect(subagents.compact(CHILD, signal)).rejects.toMatchObject({
      code: 'subagent/child-running',
      details: { childSessionId: CHILD },
    })
    expect(execute).not.toHaveBeenCalled()
  })

  it('returns the receipt on success', async () => {
    const { subagents } = await bench({ status: 'idle' })
    await expect(subagents.compact(CHILD, signal)).resolves.toEqual({ compacted: true })
  })

  it('maps a command refusal onto subagent/compaction-failed', async () => {
    const { subagents } = await bench({
      settle: async () => ({
        commandId: 'cmd-4',
        result: { kind: 'error', text: 'Compaction could not produce a useful summary.' },
      }),
      status: 'idle',
    })

    await expect(subagents.compact(CHILD, signal)).rejects.toMatchObject({
      code: 'subagent/compaction-failed',
      details: {
        childSessionId: CHILD,
        reason: 'Compaction could not produce a useful summary.',
      },
    })
  })

  it('rejects an empty child id before resolving the command', async () => {
    const { subagents, execute } = await bench({ status: 'idle' })

    await expect(subagents.compact(SessionId(''), signal)).rejects.toMatchObject({
      code: 'gateway/bad-request',
      message: 'invalid payload for subagent.compact',
    })
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('child compaction through a preset scope chain', () => {
  it('resolves the command registered in the preset scope for the child Agent', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountWorkingDirectoryFixture(ctx)
    if (ctx.get('sessionProjections') === undefined) await ctx.plugin(SessionProjectionRegistry)
    ctx.provide('agents', { get: () => undefined, list: () => [] } as never)
    await ctx.plugin(CommandRuntime)

    // A preset revision scope owns the command registration, exactly as a
    // mounted preset group does; the child Agent scope hangs below it.
    const presetKey = {}
    const preset = createScope(ctx, presetKey)
    await preset.ctx.plugin(Object.assign((inner: Context) => {
      inner.commands.register({
        name: 'compact',
        description: 'Compact older conversation history',
        handler: () => ({ kind: 'success', text: 'Compacted 1 history item.', sourceEventSeq: SessionSeq(1) }),
      })
    }, { inject: ['commands'] }))
    // The Agent object IS the child scope key, as the Agent dispatch creates it.
    const session = Session.create(CHILD)
    const child: Record<string, unknown> = { id: CHILD, status: 'idle', session }
    const childScope = createScope(ctx, child, { parent: presetKey })
    child.ctx = childScope.ctx

    await ctx.plugin(SubagentRuntime)
    bindSubagentActivation(ctx, child as never, fakeAgent(ctx, ROOT, 'idle') as never)

    await expect(ctx.subagents.compactChild(CHILD, signal)).resolves.toEqual({ compacted: true })
    const lifecycle = session.snapshotEvents().filter(event => event.type === 'command/run' || event.type === 'command/done')
    expect(lifecycle.map(event => event.type)).toEqual(['command/run', 'command/done'])
    expect(lifecycle[0]?.data).toMatchObject({ name: 'compact' })
  })
})
