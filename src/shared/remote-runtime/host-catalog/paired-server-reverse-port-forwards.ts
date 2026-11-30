import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { REVERSE_PORT_FORWARD_MAX_LISTENERS } from '../../workspace/ports/reverse-port-forward-protocol'

/** A port on this computer that a paired server reaches on its own 127.0.0.1. */
export type SavedReversePortForward = {
  id: string
  /** Port on this computer, dialed on 127.0.0.1. */
  localPort: number
  /** Port the server listens on, on its own 127.0.0.1. */
  remotePort: number
  label?: string
}

/** A paired server's reverse forwards, opened again each time it reconnects. */
export type PairedServerSavedReversePortForwards = {
  /** Digest of the host key they were made for; another machine paired under the same entry gets none. */
  hostKeyFingerprint: string
  forwards: SavedReversePortForward[]
}

export type ReversePortForwardStatus =
  /** Waiting for the server to open its port. */
  | 'connecting'
  | 'listening'
  /** Another process on the server already holds that port. */
  | 'port_in_use'
  | 'failed'
  /** The server is disconnected; its port is closed until it reconnects. */
  | 'disconnected'

export type ReversePortForwardEntry = SavedReversePortForward & {
  environmentId: string
  status: ReversePortForwardStatus
  /** Why the attach failed, when status is 'failed'. */
  error?: string
}

/** Main → renderer: a paired server's reverse forwards changed. */
export const RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL =
  'runtimeEnvironments:reversePortForwardsChanged'

export type RuntimeEnvironmentReversePortForwardsChanged = {
  environmentId: string
  forwards: ReversePortForwardEntry[]
}

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const SavedForward = lazyZodSchema(() =>
  z.object({
    id: z.string().min(1).max(64),
    localPort: Port,
    remotePort: Port,
    label: z.string().max(256).optional()
  })
)
const SavedRecord = lazyZodSchema(() =>
  z.object({
    hostKeyFingerprint: z.string().min(1).max(128),
    forwards: z.array(z.unknown())
  })
)

/** Null for a record this build can't read; unreadable or duplicate server ports are dropped. */
export function readPairedServerSavedReversePortForwards(
  raw: unknown
): PairedServerSavedReversePortForwards | null {
  const record = SavedRecord.safeParse(raw)
  if (!record.success) {
    return null
  }
  const forwards: SavedReversePortForward[] = []
  const remotePorts = new Set<number>()
  for (const candidate of record.data.forwards) {
    const forward = SavedForward.safeParse(candidate)
    if (
      !forward.success ||
      remotePorts.has(forward.data.remotePort) ||
      forwards.length >= REVERSE_PORT_FORWARD_MAX_LISTENERS
    ) {
      continue
    }
    remotePorts.add(forward.data.remotePort)
    forwards.push(forward.data)
  }
  return { hostKeyFingerprint: record.data.hostKeyFingerprint, forwards }
}
