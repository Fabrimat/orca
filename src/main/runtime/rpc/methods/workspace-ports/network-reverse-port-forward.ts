import { createServer, type Server, type Socket } from 'node:net'
import { BrowserNetworkTunnelClient } from '../../../../browser/network/tunnels/browser-network-tunnel-client'
import { BrowserNetworkTunnelOutboundMemoryBudgetRegistry } from '../../../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'
import {
  BROWSER_NETWORK_TUNNEL_MAX_STREAMS,
  BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL
} from '../../../../browser/network/tunnels/browser-network-tunnel-stream-state'
import { reserveBrowserTunnelOrcaListenerPort } from '../../../../browser/network/tunnels/browser-network-tunnel-destination-policy'
import { spliceSocketToUpstream } from '../../../../browser/network/tunnels/remote-browser-socks-upstream'
import { isOwnLinuxLoopbackClient } from '../../../../ports/linux-loopback-client-uid'
import { NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import {
  NetworkReversePortForwardAttachParams,
  type NetworkReversePortForwardEventValue,
  type ReversePortForwardListenerStatus
} from '../../../../../shared/workspace/ports/reverse-port-forward-protocol'
import { defineStreamingMethod } from '../../core'

/** Only loopback: a reverse forward reaches this machine's own processes, never its network. */
export const REVERSE_PORT_FORWARD_LISTEN_HOST = '127.0.0.1'

export type ReversePortForwardHostDeps = {
  platform: NodeJS.Platform
  /** Binds one server port; rejects with the OS error (EADDRINUSE for a busy port). */
  listen: (port: number, onConnection: (socket: Socket) => void) => Promise<Server>
  /** Whether a connection comes from this server's own user. */
  admit: (socket: Socket) => Promise<boolean>
}

const defaultDeps: ReversePortForwardHostDeps = {
  platform: process.platform,
  listen: listenOnLoopback,
  admit: (socket) => isOwnLinuxLoopbackClient(socket)
}

const outboundMemoryBudgets = new BrowserNetworkTunnelOutboundMemoryBudgetRegistry()
let nextTunnelGeneration = 1
// A desktop's newest attach replaces its last one, whose socket may not have been seen to drop yet.
const attachCleanupByDevice = new Map<string, () => void>()

// A paired desktop exposes its own localhost ports here: this host listens, the desktop dials.
export function createNetworkReversePortForwardMethods(
  overrides: Partial<ReversePortForwardHostDeps> = {},
  memoryBudgets: BrowserNetworkTunnelOutboundMemoryBudgetRegistry = outboundMemoryBudgets
) {
  const deps = { ...defaultDeps, ...overrides }
  return [
    defineStreamingMethod({
      name: 'network.reversePortForward',
      permission: 'host-admin',
      params: NetworkReversePortForwardAttachParams,
      handler: async (
        params,
        {
          connectionId,
          pairedDeviceId,
          clientKind,
          clientCapabilities,
          sendBinary,
          registerBinaryMessageHandler,
          runtime,
          signal
        },
        emit
      ) => {
        // Phones and local CLI callers never forward; only a paired desktop on its authenticated socket.
        if (
          clientKind !== 'runtime' ||
          !connectionId ||
          !pairedDeviceId ||
          !sendBinary ||
          !registerBinaryMessageHandler
        ) {
          throw new Error('authenticated_binary_port_forward_required')
        }
        if (!clientCapabilities?.includes(NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY)) {
          throw new Error('reverse_port_forward_capability_required')
        }
        // Who connects is checked by uid in /proc/net; other platforms have no electron-free lookup yet.
        if (deps.platform !== 'linux') {
          throw new Error('reverse_port_forward_unsupported_platform')
        }
        if (signal?.aborted) {
          return
        }
        const outboundMemory = memoryBudgets.acquire(`${pairedDeviceId}:reverse-port-forward`)
        if (!outboundMemory) {
          throw new Error('port_forward_memory_admission_failed')
        }
        const tunnelGeneration = nextTunnelGeneration++
        let resolveClosed = (): void => {}
        const closed = new Promise<void>((resolve) => {
          resolveClosed = resolve
        })
        const servers: Server[] = []
        const releases: (() => void)[] = []
        const sockets = new Set<Socket>()
        // Streams open only after `ready` reaches the desktop, which builds its end on that event.
        let held: (() => void)[] | null = []
        let cleaned = false
        let client: BrowserNetworkTunnelClient | null = null
        let unregisterBinary = (): void => {}
        const cleanup = (): void => {
          if (cleaned) {
            return
          }
          cleaned = true
          held = null
          if (attachCleanupByDevice.get(pairedDeviceId) === cleanup) {
            attachCleanupByDevice.delete(pairedDeviceId)
          }
          for (const server of servers) {
            server.close()
          }
          for (const socket of sockets) {
            socket.destroy()
          }
          releases.forEach((release) => release())
          try {
            unregisterBinary()
          } finally {
            try {
              client?.close()
            } finally {
              outboundMemory.release()
              resolveClosed()
            }
          }
        }
        const forward = (socket: Socket, remotePort: number): void => {
          const tunnel = client
          if (cleaned || !tunnel || socket.destroyed) {
            socket.destroy()
            return
          }
          tunnel.open({ host: REVERSE_PORT_FORWARD_LISTEN_HOST, port: remotePort }).then(
            (upstream) => {
              if (cleaned || socket.destroyed) {
                upstream.destroy()
                socket.destroy()
                return
              }
              spliceSocketToUpstream(socket, upstream)
            },
            () => socket.destroy()
          )
        }
        const accept = (socket: Socket, remotePort: number): void => {
          if (cleaned) {
            socket.destroy()
            return
          }
          sockets.add(socket)
          socket.on('close', () => sockets.delete(socket))
          socket.on('error', () => socket.destroy())
          void deps.admit(socket).then(
            (admitted) => {
              if (!admitted) {
                console.warn(
                  `[reverse-port-forward] Refused a connection to :${remotePort} from another account.`
                )
                socket.destroy()
                return
              }
              if (held) {
                held.push(() => forward(socket, remotePort))
                return
              }
              forward(socket, remotePort)
            },
            () => socket.destroy()
          )
        }
        try {
          client = new BrowserNetworkTunnelClient({
            tunnelGeneration,
            sendBinary: (bytes) => sendBinary(bytes) !== false,
            outboundMemory,
            flowControl: BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL,
            onClosed: () => {
              try {
                emit({ type: 'closed', tunnelGeneration })
              } finally {
                cleanup()
              }
            }
          })
          const tunnel = client
          unregisterBinary = registerBinaryMessageHandler((bytes) => tunnel.handleBinary(bytes))
          runtime.registerSubscriptionCleanup(
            JSON.stringify(['network-reverse-port-forward', connectionId, tunnelGeneration]),
            cleanup,
            connectionId
          )
          signal?.addEventListener('abort', cleanup, { once: true })
          // Frees the ports before binding them again.
          attachCleanupByDevice.get(pairedDeviceId)?.()
          attachCleanupByDevice.set(pairedDeviceId, cleanup)
          const listeners: { remotePort: number; status: ReversePortForwardListenerStatus }[] = []
          for (const { remotePort } of params.listeners) {
            listeners.push({
              remotePort,
              status: await openListener(deps, remotePort, accept, servers, releases, () => cleaned)
            })
            if (cleaned) {
              return
            }
          }
          const ready: NetworkReversePortForwardEventValue = {
            type: 'ready',
            tunnelGeneration,
            listeners
          }
          emit(ready)
          const waiting = held ?? []
          held = null
          waiting.forEach((start) => start())
          await closed
        } finally {
          signal?.removeEventListener('abort', cleanup)
          cleanup()
        }
      }
    })
  ]
}

async function openListener(
  deps: ReversePortForwardHostDeps,
  remotePort: number,
  accept: (socket: Socket, remotePort: number) => void,
  servers: Server[],
  releases: (() => void)[],
  isCleaned: () => boolean
): Promise<ReversePortForwardListenerStatus> {
  try {
    const server = await deps.listen(remotePort, (socket) => accept(socket, remotePort))
    // The attach ended while this bound; its cleanup has already run.
    if (isCleaned()) {
      server.close()
      return 'failed'
    }
    servers.push(server)
    // This host's own paired clients must not reach the desktop through `network.portForward`.
    releases.push(reserveBrowserTunnelOrcaListenerPort(remotePort))
    return 'listening'
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined
    if (code !== 'EADDRINUSE') {
      console.warn(`[reverse-port-forward] Could not listen on :${remotePort}:`, error)
    }
    return code === 'EADDRINUSE' ? 'port_in_use' : 'failed'
  }
}

function listenOnLoopback(port: number, onConnection: (socket: Socket) => void): Promise<Server> {
  // Half-open keeps a response flowing after a client shuts down its request side.
  const server = createServer(
    { noDelay: true, pauseOnConnect: true, allowHalfOpen: true },
    (socket) => onConnection(socket)
  )
  server.maxConnections = BROWSER_NETWORK_TUNNEL_MAX_STREAMS
  return new Promise((resolve, reject) => {
    const onError = (error: Error): void => reject(error)
    server.once('error', onError)
    server.listen({ host: REVERSE_PORT_FORWARD_LISTEN_HOST, port, exclusive: true }, () => {
      server.off('error', onError)
      server.on('error', (error) =>
        console.warn(`[reverse-port-forward] Listener on :${port} failed:`, error)
      )
      resolve(server)
    })
  })
}

export const NETWORK_REVERSE_PORT_FORWARD_METHODS = createNetworkReversePortForwardMethods()
