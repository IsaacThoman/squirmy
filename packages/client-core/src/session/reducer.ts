import { ServerSessionCommand, SessionCommand } from '@squirmy/contracts'
import { z } from 'zod'
import { reduceParsedSession, type AnySessionCommand, type Session, type SessionInput } from './core.js'

export {
  createInitialSession,
  CYCLE_LIMIT,
  HISTORY_LIMIT,
  joinSession,
  peekNextEntry,
  positionAt,
  PREVIOUS_DISPLAY_LIMIT,
  PREVIOUS_RESTART_MS,
  queueBehind,
  queueChanged,
  queuedCount,
  randomSeed,
  reduceParsedSession,
  splitSession,
  upcomingEntries,
  withoutSleepTimer,
  type AnySessionCommand,
  type PeekedNextEntry,
  type Session,
  type SessionInput,
} from './core.js'

let anyCommandSchema: z.ZodType<AnySessionCommand> | undefined
function getAnyCommandSchema(): z.ZodType<AnySessionCommand> {
  return anyCommandSchema ??= z.union([SessionCommand, ServerSessionCommand])
}

/**
 * Applies one command. Pure and deterministic. Returns the same object when the command
 * is invalid, unknown or changes nothing, so callers can detect no-ops by identity.
 */
export function reduceSession(session: Session, input: SessionInput): Session {
  const parsed = getAnyCommandSchema().safeParse(input.command)
  if (!parsed.success) return session
  return reduceParsedSession(session, { ...input, command: parsed.data })
}
