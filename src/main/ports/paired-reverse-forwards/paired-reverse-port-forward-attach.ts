import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { subscribeRemoteRuntimeTransport } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-transport'
import type { RemoteRuntimeTransportSubscription } from '../../../shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import type { BrowserNetworkTunnelOpen } from '../../../shared/browser/network/tunnels/browser-network-tunnel-protocol'
import {
  NetworkReversePortForwardEvent,
  type ReversePortForwardListenerStatus
} from '../../../shared/workspace/ports/reverse-port-forward-protocol'
import { BrowserNetworkTunnelSession } from '../../browser/network/tunnels/browser-network-tunnel-session'
import {
  BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL,
  type BrowserNetworkTunnelSocket
} from '../../browser/network/tunnels/browser-network-tunnel-stream-state'
import type { BrowserNetworkTunnelOutboundMemoryLease } from '../../browser/network/tunnels/browser-network-tunnel-outbound-memory-budget'
import { BrowserTunnelDestinationBlockedError } from '../../browser/network/tunnels/browser-network-tunnel-destination-policy'
import { connectNativeLoopbackTarget } from '../../browser/network/execution-routes/browser-network-execution-route'

const ATTACH_TIMEOUT_MS = 15_000
const WS_SOFT_CAP_BYTES = 1024 * 1024
const WS_MAX_QUEUED_BYTES = 7 * 1024 * 1024

/** One server port and the port on this computer its connections reach. */
export type ReverseForwardTarget = { remotePort: number; localPort: number }

/** The only dial a reverse stream may make: the port this desktop paired with the server's port.
 *  The server names its own port in each Open; it never chooses where the stream lands here. */
export function reverseForwardDialTarget(
  open: BrowserNetworkTunnelOpen,
  targets: ReadonlyMap<number, number>
): BrowserNetworkTunnelOpen {
  const localPort = open.host === '127.0.0.1' ? targets.get(open.port) : undefined
  if (localPort === undefined) {
    throw new BrowserTunnelDestinationBlockedError('not_forwarded')
  }
  // IPv4 on purpose: Windows often resolves localhost to ::1, where most local MCP servers don't listen.
  return { host: '127.0.0.1', port: localPort }
}

type AttachOptions = {
  connection: PairedRuntimeConnection
  targets: readonly ReverseForwardTarget[]
  outboundMemory: BrowserNetworkTunnelOutboundMemoryLease
  /** Fires once, after start() resolved, when the server or the socket ends the attach. */
  onClosed: (error: Error) => void
  connect?: (target: BrowserNetworkTunnelOpen) => BrowserNetworkTunnelSocket
}

/** One paired server's reverse forwards on one socket: the server listens, this desktop dials. */
export class PairedReversePortForwardAttach {
  private subscription: RemoteRuntimeTransportSubscription | null = null
  private session: BrowserNetworkTunnelSession | null = null
  private closed = false
  private started = false
  private readonly dialTable: ReadonlyMap<number, number>

  constructor(private readonly options: AttachOptions) {
    this.dialTable = new Map(options.targets.map((target) => [target.remotePort, target.localPort]))
  }

  /** Resolves with each server port's outcome once the server listens. */
  async start(): Promise<Map<number, ReversePortForwardListenerStatus>> {
    let resolveReady = (_value: Map<number, ReversePortForwardListenerStatus>): void => {}
    let rejectReady = (_error: Error): void => {}
    const ready = new Promise<Map<number, ReversePortForwardListenerStatus>>((resolve, reject) => {
      resolveReady = resolve
      rejectReady = reject
    })
    void ready.catch(() => undefined)
    const fail = (error: Error): void => {
      if (this.closed) {
        return
      }
      rejectReady(error)
      this.close()
      if (this.started) {
        this.options.onClosed(error)
      }
    }
    const subscription = await subscribeRemoteRuntimeTransport(
      this.options.connection,
      'network.reversePortForward',
      { listeners: this.options.targets.map(({ remotePort }) => ({ remotePort })) },
      ATTACH_TIMEOUT_MS,
      {
        onResponse: (response) => {
          if (this.closed) {
            return
          }
          if (!response.ok) {
            fail(new RemoteRuntimeClientError(response.error.code, response.error.message))
            return
          }
          const parsed = NetworkReversePortForwardEvent.safeParse(response.result)
          if (!parsed.success) {
            fail(new Error('Invalid reverse port forward response'))
            return
          }
          const event = parsed.data
          if (event.type === 'closed' || this.session) {
            fail(new Error('Reverse port forward closed by the server'))
            return
          }
          try {
            this.session = this.createSession(event.tunnelGeneration, fail)
          } catch (error) {
            fail(error instanceof Error ? error : new Error(String(error)))
            return
          }
          resolveReady(
            new Map(event.listeners.map((listener) => [listener.remotePort, listener.status]))
          )
        },
        onBinary: (bytes) => {
          if (this.closed) {
            return
          }
          if (!this.session) {
            fail(new Error('Reverse port forward received data before readiness'))
            return
          }
          this.session.handleBinary(bytes)
        },
        onError: (error) => fail(error),
        onClose: () => fail(new Error('Reverse port forward transport closed'))
      },
      {
        perMessageDeflate: false,
        outboundQueue: {
          softCapBytes: WS_SOFT_CAP_BYTES,
          maxQueuedBytes: WS_MAX_QUEUED_BYTES,
          maxQueuedFrames: 2_048,
          maxDrainFramesPerTurn: 4
        },
        outboundMemoryBudget: this.options.outboundMemory,
        clientCapabilities: [NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY]
      }
    )
    if (this.closed) {
      subscription.close()
      throw new Error('Reverse port forward closed during startup')
    }
    this.subscription = subscription
    const timeout = setTimeout(
      () =>
        fail(
          new RemoteRuntimeClientError('runtime_timeout', 'Reverse port forward attach timed out.')
        ),
      ATTACH_TIMEOUT_MS
    )
    try {
      const statuses = await ready
      this.started = true
      return statuses
    } finally {
      clearTimeout(timeout)
    }
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    const session = this.session
    this.session = null
    try {
      session?.close()
    } finally {
      this.subscription?.close()
      this.subscription = null
    }
  }

  private createSession(
    tunnelGeneration: number,
    fail: (error: Error) => void
  ): BrowserNetworkTunnelSession {
    const connect = this.options.connect ?? connectNativeLoopbackTarget
    return new BrowserNetworkTunnelSession({
      tunnelGeneration,
      // Orca's own listeners stay refused by the native loopback dial.
      connect: (open) => connect(reverseForwardDialTarget(open, this.dialTable)),
      sendBinary: (bytes) => this.subscription?.sendBinary(bytes) ?? false,
      flowControl: BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL,
      claimAggregateRetainedBytes: this.options.outboundMemory.claimApplicationBytes,
      onClose: () => fail(new Error('Reverse port forward tunnel closed'))
    })
  }
}
