import { createServer, connect, type Server } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import '../../../../../shared/remote-runtime/protocol/protocol-version'
import { NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/workspace-ports-runtime-capabilities'
import { BrowserNetworkTunnelSession } from '../../../../browser/network/tunnels/browser-network-tunnel-session'
import { BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL } from '../../../../browser/network/tunnels/browser-network-tunnel-stream-state'
import { connectNativeLoopbackTarget } from '../../../../browser/network/execution-routes/browser-network-execution-route'
import { reverseForwardDialTarget } from '../../../../ports/paired-reverse-forwards/paired-reverse-port-forward-attach'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { createNetworkReversePortForwardMethods } from './network-reverse-port-forward'

function runtime(): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the method reads only these accessors; OrcaRuntimeService is a class, so a structural double cannot satisfy it without the cast.
  return {
    getRuntimeId: () => 'runtime-a',
    registerSubscriptionCleanup: () => {}
  } as unknown as OrcaRuntimeService
}

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))))
})

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return boundPort(server)
}

function boundPort(server: Server): number {
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('no port')
  }
  return address.port
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = boundPort(server)
  await new Promise((done) => server.close(done))
  return port
}

/** One desktop attach: the real server method on one side, the desktop's pinned session on the other. */
function attachDesktop(remotePorts: number[], dialTable: Map<number, number>) {
  const dispatcher = new RpcDispatcher({
    runtime: runtime(),
    // The real uid admission reads this kernel's /proc/net tables.
    methods: createNetworkReversePortForwardMethods({ platform: 'linux' })
  })
  const abort = new AbortController()
  let toServer: (bytes: Uint8Array<ArrayBufferLike>) => void = () => {}
  let session: BrowserNetworkTunnelSession | null = null
  let resolveReady: (listeners: { remotePort: number; status: string }[]) => void = () => {}
  const ready = new Promise<{ remotePort: number; status: string }[]>((resolve) => {
    resolveReady = resolve
  })
  const done = dispatcher.dispatchStreaming(
    {
      id: 'reverse',
      authToken: 'bound-by-websocket',
      method: 'network.reversePortForward',
      params: { listeners: remotePorts.map((remotePort) => ({ remotePort })) }
    },
    (reply) => {
      const { result } = JSON.parse(reply)
      if (result?.type !== 'ready') {
        return
      }
      session = new BrowserNetworkTunnelSession({
        tunnelGeneration: result.tunnelGeneration,
        connect: (open) => connectNativeLoopbackTarget(reverseForwardDialTarget(open, dialTable)),
        sendBinary: (bytes) => {
          const copy = bytes.slice()
          queueMicrotask(() => toServer(copy))
          return true
        },
        flowControl: BROWSER_NETWORK_TUNNEL_REVERSE_FLOW_CONTROL
      })
      resolveReady(result.listeners)
    },
    {
      connectionId: 'connection-a',
      clientKind: 'runtime',
      pairedDeviceId: 'device-a',
      clientCapabilities: [NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY],
      signal: abort.signal,
      sendBinary: (bytes) => {
        const copy = bytes.slice()
        queueMicrotask(() => session?.handleBinary(copy))
        return true
      },
      registerBinaryMessageHandler: (handler) => {
        toServer = handler
        return () => {}
      }
    }
  )
  return { ready, done, abort }
}

function exchange(port: number, payload: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port })
    let received = ''
    socket.on('connect', () => socket.end(payload))
    socket.on('data', (chunk) => {
      received += chunk.toString()
    })
    socket.on('error', () => resolve(`error:${received}`))
    socket.on('close', () => resolve(received))
  })
}

describe.skipIf(process.platform !== 'linux')('network.reversePortForward', () => {
  it('carries a server connection to the desktop port it was paired with, and closes with the attach', async () => {
    const desktopPort = await listen(createServer((socket) => socket.pipe(socket)))
    const serverPort = await freePort()
    const { ready, done, abort } = attachDesktop([serverPort], new Map([[serverPort, desktopPort]]))
    await expect(ready).resolves.toEqual([{ remotePort: serverPort, status: 'listening' }])

    await expect(exchange(serverPort, 'hello over the reverse tunnel')).resolves.toBe(
      'hello over the reverse tunnel'
    )

    abort.abort()
    await done
    await expect(exchange(serverPort, 'after disconnect')).resolves.toBe('error:')
  })

  it("frees a desktop's ports when it attaches again before its old socket is seen to drop", async () => {
    const desktopPort = await listen(createServer((socket) => socket.pipe(socket)))
    const serverPort = await freePort()
    const table = new Map([[serverPort, desktopPort]])
    const first = attachDesktop([serverPort], table)
    await expect(first.ready).resolves.toEqual([{ remotePort: serverPort, status: 'listening' }])

    const second = attachDesktop([serverPort], table)
    await expect(second.ready).resolves.toEqual([{ remotePort: serverPort, status: 'listening' }])
    await first.done
    await expect(exchange(serverPort, 'through the new attach')).resolves.toBe(
      'through the new attach'
    )

    second.abort.abort()
    await second.done
  })

  it('reports a server port another process already holds', async () => {
    const busyPort = await listen(createServer())
    const { ready, done, abort } = attachDesktop([busyPort], new Map([[busyPort, 1]]))
    await expect(ready).resolves.toEqual([{ remotePort: busyPort, status: 'port_in_use' }])
    abort.abort()
    await done
  })
})

describe('reverseForwardDialTarget', () => {
  it('dials only the paired desktop port on IPv4 loopback, whatever the server names', () => {
    const table = new Map([[7000, 8080]])
    expect(reverseForwardDialTarget({ host: '127.0.0.1', port: 7000 }, table)).toEqual({
      host: '127.0.0.1',
      port: 8080
    })
    for (const open of [
      { host: '127.0.0.1', port: 8080 },
      { host: 'localhost', port: 7000 },
      { host: '10.0.0.5', port: 7000 },
      { host: '::1', port: 7000 }
    ]) {
      expect(() => reverseForwardDialTarget(open, table)).toThrow('destination_blocked')
    }
  })
})

describe('network.reversePortForward admission', () => {
  it('refuses phones, clients without the capability and hosts without a uid lookup', async () => {
    const request = {
      id: 'reverse',
      authToken: 'bound-by-websocket',
      method: 'network.reversePortForward',
      params: { listeners: [{ remotePort: 7000 }] }
    }
    const desktop = {
      connectionId: 'connection-a',
      clientKind: 'runtime' as const,
      pairedDeviceId: 'device-a',
      clientCapabilities: [NETWORK_REVERSE_PORT_FORWARD_RUNTIME_CAPABILITY],
      sendBinary: vi.fn(() => true)
    }
    for (const [platform, context, error] of [
      [
        'linux',
        { ...desktop, clientKind: 'mobile' as const },
        'authenticated_binary_port_forward_required'
      ],
      ['linux', { ...desktop, clientCapabilities: [] }, 'reverse_port_forward_capability_required'],
      ['darwin', desktop, 'reverse_port_forward_unsupported_platform']
    ] as const) {
      const listen = vi.fn()
      const dispatcher = new RpcDispatcher({
        runtime: runtime(),
        methods: createNetworkReversePortForwardMethods({ platform, listen })
      })
      const replies: string[] = []
      await dispatcher.dispatchStreaming(request, (reply) => replies.push(reply), {
        ...context,
        registerBinaryMessageHandler: vi.fn()
      })
      expect(JSON.parse(replies[0]!).error.message).toBe(error)
      expect(listen).not.toHaveBeenCalled()
    }
  })
})
