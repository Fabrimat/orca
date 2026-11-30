import type {
  ReversePortForwardEntry,
  ReversePortForwardStatus,
  SavedReversePortForward
} from '../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'
import {
  REVERSE_PORT_FORWARD_MAX_LISTENERS,
  type ReversePortForwardListenerStatus
} from '../../../shared/workspace/ports/reverse-port-forward-protocol'
import type { BrowserNetworkTunnelOutboundMemoryLease } from '../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'
import type { PairedReversePortForwardAttach } from './paired-reverse-port-forward-attach'

type ReverseForwardLiveStatus = ReversePortForwardListenerStatus | 'connecting' | 'disconnected'

/** One paired server's live reverse forwards on this desktop. */
export type LiveReverseForwardServer = {
  attach: Pick<PairedReversePortForwardAttach, 'start' | 'close'> | null
  outboundMemory: BrowserNetworkTunnelOutboundMemoryLease | null
  statuses: Map<number, ReverseForwardLiveStatus>
  error?: string
  /** Advanced by each attach or stop, so a superseded attach never claims the server. */
  generation: number
  retryTimer: ReturnType<typeof setTimeout> | null
  retryCount: number
  /** A person disconnected the server; nothing reattaches until it reconnects. */
  stopped: boolean
}

const live = new Map<string, LiveReverseForwardServer>()

export function liveReverseForwardServer(environmentId: string): LiveReverseForwardServer {
  let server = live.get(environmentId)
  if (!server) {
    server = {
      attach: null,
      outboundMemory: null,
      statuses: new Map(),
      generation: 0,
      retryTimer: null,
      retryCount: 0,
      stopped: false
    }
    live.set(environmentId, server)
  }
  return server
}

export function peekLiveReverseForwardServer(
  environmentId: string
): LiveReverseForwardServer | undefined {
  return live.get(environmentId)
}

export function liveReverseForwardServerIds(): string[] {
  return [...live.keys()]
}

/** Lets go of a server's memory lease and state; its attach must already be closed. */
export function releaseLiveReverseForwardServer(environmentId: string): void {
  live.get(environmentId)?.outboundMemory?.release()
  live.delete(environmentId)
}

export function detachReverseForwards(server: LiveReverseForwardServer): void {
  const current = server.attach
  server.attach = null
  current?.close()
}

export function clearReverseForwardRetry(server: LiveReverseForwardServer): void {
  if (server.retryTimer) {
    clearTimeout(server.retryTimer)
    server.retryTimer = null
  }
}

export function markAllReverseForwards(
  server: LiveReverseForwardServer,
  status: ReverseForwardLiveStatus
): void {
  server.statuses = new Map(Array.from(server.statuses.keys(), (port) => [port, status]))
}

export function reverseForwardEntries(
  environmentId: string,
  forwards: readonly SavedReversePortForward[]
): ReversePortForwardEntry[] {
  const server = live.get(environmentId)
  return forwards.map((forward) => {
    const status: ReversePortForwardStatus =
      server?.statuses.get(forward.remotePort) ?? 'disconnected'
    return {
      ...forward,
      environmentId,
      status,
      ...(status === 'failed' && server?.error ? { error: server.error } : {})
    }
  })
}

export function assertReverseForwardFits(
  forwards: readonly SavedReversePortForward[],
  remotePort: number
): void {
  if (forwards.some((forward) => forward.remotePort === remotePort)) {
    throw new Error(`Server port ${remotePort} is already forwarded from this computer.`)
  }
  if (forwards.length >= REVERSE_PORT_FORWARD_MAX_LISTENERS) {
    throw new Error(
      `A server can reach at most ${REVERSE_PORT_FORWARD_MAX_LISTENERS} ports of this computer.`
    )
  }
}
