/**
 * Browser-facing subagent prompt and interrupt request validation plus the
 * stable prompt failure codes returned by the Remote surface.
 *
 * @module @deepseek-ai/dsh-subagent
 */

import { AttachmentError } from '@deepseek-ai/dsh-attachment'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { z } from 'zod'
import type { SubagentRetireRequest } from './control-types.ts'
import { SubagentError } from './error.ts'

const SESSION_ID_SCHEMA = z.string().min(1)
const CONTROL_ID_SCHEMAS = {
  'subagent.prompt': z.object({
    childSessionId: SESSION_ID_SCHEMA,
    delivery: z.enum(['queue', 'steer']),
  }),
  'subagent.interrupt': z.object({
    childSessionId: SESSION_ID_SCHEMA,
  }),
  'subagent.compact': z.object({
    childSessionId: SESSION_ID_SCHEMA,
  }),
  'subagent.setRetired': z.object({
    parentSessionId: SESSION_ID_SCHEMA,
    childSessionId: SESSION_ID_SCHEMA,
    retired: z.boolean(),
  }),
} as const

/**
 * Apply the subagent payload checks that are stricter than generated
 * branded-string codecs.
 * @param method - method name carried in the failure message.
 * @param payload - decoded control fields to validate.
 * @throws {RemoteError} `gateway/bad-request` with the original Zod issues.
 */
export function validateControlRequest(
  method: keyof typeof CONTROL_ID_SCHEMAS,
  payload: unknown,
): void {
  const parsed = CONTROL_ID_SCHEMAS[method].safeParse(payload)
  if (!parsed.success) {
    throw new RemoteError('gateway/bad-request', `invalid payload for ${method}`, { issues: parsed.error.issues })
  }
}

/**
 * Refuse one continuation prompt without exposing provider detail: admission
 * failures the caller can act on keep their own code, everything else is
 * internal.
 * @param error - the thrown value.
 * @param childSessionId - the addressed child.
 * @param signal - the caller's cancellation.
 * @returns Never — the refusal is thrown.
 * @throws {RemoteError} always.
 */
export function rejectPrompt(error: unknown, childSessionId: SessionId, signal: AbortSignal): never {
  if (isCancellation(error, signal)) {
    throw new RemoteError('gateway/cancelled', 'subagent prompt was cancelled', {}, { cause: error })
  }
  if (error instanceof AttachmentError) {
    throw new RemoteError('subagent/attachment-invalid', error.message, { reason: error.code }, { cause: error })
  }
  if (error instanceof SubagentError) {
    switch (error.code) {
      case 'MODEL_DOES_NOT_SUPPORT_IMAGES':
        throw new RemoteError(
          'subagent/attachment-invalid',
          error.message,
          { reason: error.code },
          { cause: error },
        )
      case 'NOT_RESUMABLE':
        throw new RemoteError(
          'subagent/not-resumable',
          'subagent cannot be resumed',
          { childSessionId },
          { cause: error },
        )
      case 'UNAUTHORIZED':
        throw new RemoteError(
          'subagent/unauthorized',
          'subagent membership in the active tree could not be verified',
          { childSessionId },
          { cause: error },
        )
      case 'DRAINING':
      case 'ACTIVATION_CLOSING':
      case 'ACTIVATION_LIMIT_REACHED':
      case 'CONTINUATION_UNAVAILABLE':
      case 'PERSISTENCE_UNAVAILABLE':
        throw new RemoteError(
          'subagent/delivery-unavailable',
          'subagent follow-up is temporarily unavailable',
          { childSessionId },
          { cause: error },
        )
      // A code outside the admission vocabulary is not the caller's move to make.
      default:
        break
    }
  }
  throw new RemoteError('gateway/internal', 'subagent prompt failed', {}, { cause: error })
}

function isCancellation(error: unknown, signal: AbortSignal): boolean {
  return signal.aborted || (error instanceof SubagentError && error.code === 'CANCELLED')
}

/**
 * Map one catalog-retirement failure onto the stable Remote vocabulary.
 * @param error - the thrown value.
 * @param request - the caller's toggle.
 * @returns Never — the refusal is thrown.
 * @throws {RemoteError} always.
 */
export function rejectRetirement(error: unknown, request: SubagentRetireRequest): never {
  if (error instanceof SubagentError) {
    switch (error.code) {
      case 'PARENT_NOT_ACTIVE':
        throw new RemoteError(
          'subagent/parent-inactive',
          error.message,
          { parentSessionId: request.parentSessionId },
          { cause: error },
        )
      case 'NOT_A_DIRECT_CHILD':
        throw new RemoteError(
          'subagent/not-a-child',
          'the addressed session is not a direct child of that parent',
          { childSessionId: request.childSessionId },
          { cause: error },
        )
      case 'CHILD_RUNNING':
        throw new RemoteError(
          'subagent/child-running',
          'a running subagent cannot be retired',
          { childSessionId: request.childSessionId },
          { cause: error },
        )
      case 'PERSISTENCE_UNAVAILABLE':
        throw new RemoteError(
          'subagent/delivery-unavailable',
          'subagent retirement is temporarily unavailable',
          { childSessionId: request.childSessionId },
          { cause: error },
        )
      // A code outside the retirement vocabulary is not the caller's move to make.
      default:
        break
    }
  }
  throw new RemoteError('gateway/internal', 'subagent retirement failed', {}, { cause: error })
}

/**
 * Map one child-compaction failure onto the stable Remote vocabulary.
 * @param error - the thrown value.
 * @param childSessionId - the addressed child.
 * @returns the refusal to throw.
 * @throws {RemoteError} for a `SubagentError` outside the compaction vocabulary.
 */
export function rejectCompaction(error: unknown, childSessionId: SessionId): RemoteError {
  if (error instanceof SubagentError) {
    switch (error.code) {
      case 'CHILD_RUNNING':
        return new RemoteError(
          'subagent/child-running',
          'a running subagent cannot be compacted',
          { childSessionId },
          { cause: error },
        )
      case 'NOT_RESUMABLE':
      case 'CONTINUATION_UNAVAILABLE':
        return new RemoteError(
          'subagent/not-resumable',
          'subagent cannot be restored for compaction',
          { childSessionId },
          { cause: error },
        )
      case 'UNAUTHORIZED':
        return new RemoteError(
          'subagent/unauthorized',
          'subagent membership in the active tree could not be verified',
          { childSessionId },
          { cause: error },
        )
      case 'ACTIVATION_LIMIT_REACHED':
      case 'PERSISTENCE_UNAVAILABLE':
        return new RemoteError(
          'subagent/delivery-unavailable',
          'subagent compaction is temporarily unavailable',
          { childSessionId },
          { cause: error },
        )
      case 'COMPACTION_UNAVAILABLE':
        return new RemoteError(
          'subagent/compaction-unavailable',
          'the Host has no compaction service',
          { childSessionId },
          { cause: error },
        )
      // A code outside the compaction vocabulary is not the caller's move to make.
      default:
        break
    }
  }
  return new RemoteError(
    'subagent/compaction-failed',
    'compaction refused this history',
    { childSessionId, reason: error instanceof Error ? error.message : String(error) },
    { cause: error },
  )
}
