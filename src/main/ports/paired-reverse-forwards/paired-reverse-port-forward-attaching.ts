import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { SavedReversePortForward } from '../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { BrowserNetworkTunnelOutboundMemoryBudgetRegistry } from '../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'
import { PairedReversePortForwardAttach } from './paired-reverse-port-forward-attach'
import {
  clearReverseForwardRetry,
  detachReverseForwards,
  liveReverseForwardServer,
  markAllReverseForwards,
  type LiveReverseForwardServer
} from './paired-reverse-port-forward-state'

const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000, 60_000]
const outboundMemoryBudgets = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry()

/** What attaching needs from the server's saved forwards and change queue. */
export type ReverseForwardAttachContext = {
  forwards: (environmentId: string) => SavedReversePortForward[]
  hostKey: (environmentId: string) => string | undefined
  resolveConnection: (environmentId: string) => Promise<PairedRuntimeConnection>
  createAttach?: (
    options: ConstructorParameters<typeof PairedReversePortForwardAttach>[0]
  ) => Pick<PairedReversePortForwardAttach, 'start' | 'close'>
  publish: (environmentId: string) => void
  /** Runs `change` behind the server's other changes. */
  queue: (environmentId: string, change: () => Promise<void>) => void
}

/** (Re)opens the server's saved reverse forwards on a fresh attach; failures retry with backoff. */
export async function attachReverseForwards(
  environmentId: string,
  ctx: ReverseForwardAttachContext
): Promise<void> {
  const server = liveReverseForwardServer(environmentId)
  const generation = ++server.generation
  detachReverseForwards(server)
  clearReverseForwardRetry(server)
  server.stopped = false
  server.error = undefined
  const forwards = ctx.forwards(environmentId)
  server.statuses = new Map(forwards.map((forward) => [forward.remotePort, 'connecting']))
  ctx.publish(environmentId)
  if (forwards.length === 0) {
    return
  }
  try {
    const connection = await ctx.resolveConnection(environmentId)
    const hostKey = ctx.hostKey(environmentId)
    if (hostKey && runtimeHostKeyFingerprint(connection.hostPublicKeyB64) !== hostKey) {
      throw new Error('This server was paired with another machine since its ports were forwarded.')
    }
    if (server.generation !== generation) {
      return
    }
    server.outboundMemory ??= outboundMemoryBudgets.acquire(environmentId)
    if (!server.outboundMemory) {
      throw new Error('Reverse port forward outbound memory admission failed')
    }
    const create = ctx.createAttach ?? ((options) => new PairedReversePortForwardAttach(options))
    const next = create({
      connection,
      targets: forwards.map(({ remotePort, localPort }) => ({ remotePort, localPort })),
      outboundMemory: server.outboundMemory,
      onClosed: () => {
        if (server.generation !== generation || server.stopped) {
          return
        }
        server.attach = null
        markAllReverseForwards(server, 'disconnected')
        ctx.publish(environmentId)
        scheduleRetry(environmentId, server, ctx)
      }
    })
    server.attach = next
    const statuses = await next.start()
    if (server.generation !== generation) {
      next.close()
      return
    }
    server.retryCount = 0
    server.statuses = new Map(
      forwards.map((forward) => [forward.remotePort, statuses.get(forward.remotePort) ?? 'failed'])
    )
    ctx.publish(environmentId)
  } catch (error) {
    if (server.generation !== generation) {
      return
    }
    detachReverseForwards(server)
    const message = error instanceof Error ? error.message : String(error)
    // Retrying can't help a server that has no way to check who connects to its ports.
    const unsupported = message.includes('reverse_port_forward_unsupported_platform')
    server.error = unsupported ? 'This server can share ports only when it runs on Linux.' : message
    markAllReverseForwards(server, 'failed')
    ctx.publish(environmentId)
    if (!unsupported) {
      scheduleRetry(environmentId, server, ctx)
    }
  }
}

function scheduleRetry(
  environmentId: string,
  server: LiveReverseForwardServer,
  ctx: ReverseForwardAttachContext
): void {
  if (server.stopped || ctx.forwards(environmentId).length === 0) {
    return
  }
  clearReverseForwardRetry(server)
  const delay = RETRY_DELAYS_MS[Math.min(server.retryCount, RETRY_DELAYS_MS.length - 1)]!
  server.retryCount += 1
  const generation = server.generation
  server.retryTimer = setTimeout(() => {
    server.retryTimer = null
    if (server.generation !== generation || server.stopped) {
      return
    }
    ctx.queue(environmentId, () =>
      server.generation === generation && !server.stopped
        ? attachReverseForwards(environmentId, ctx)
        : Promise.resolve()
    )
  }, delay)
  server.retryTimer.unref?.()
}
