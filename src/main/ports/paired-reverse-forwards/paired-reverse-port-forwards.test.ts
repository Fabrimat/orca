import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import {
  addPairedReversePortForward,
  closeAllPairedReversePortForwards,
  closePairedReversePortForwards,
  configurePairedReversePortForwards,
  listPairedReversePortForwards,
  restorePairedReversePortForwards
} from './paired-reverse-port-forwards'

const connection: PairedRuntimeConnection = {
  endpoint: 'ws://127.0.0.1:9',
  hostPublicKeyB64: 'host-key-a',
  credential: { kind: 'token', deviceToken: 'device-token' }
}

type FakeAttach = {
  targets: unknown
  close: ReturnType<typeof vi.fn<() => void>>
  drop: () => void
}

function configure(saved = new Map<string, unknown>()) {
  const attaches: FakeAttach[] = []
  configurePairedReversePortForwards({
    resolveConnection: async () => connection,
    onChanged: () => {},
    saved: {
      all: () => Object.fromEntries(saved),
      set: (environmentId, record) =>
        record ? saved.set(environmentId, record) : saved.delete(environmentId)
    },
    createAttach: (options) => {
      const attach: FakeAttach = {
        targets: options.targets,
        close: vi.fn<() => void>(),
        drop: () => options.onClosed(new Error('socket closed'))
      }
      attaches.push(attach)
      return {
        start: async () =>
          new Map(options.targets.map((target) => [target.remotePort, 'listening' as const])),
        close: attach.close
      }
    }
  })
  return { saved, attaches }
}

afterEach(() => {
  closeAllPairedReversePortForwards()
  vi.useRealTimers()
})

describe('paired reverse port forwards', () => {
  it('reopens after a dropped socket, but not after a person disconnects the server', async () => {
    vi.useFakeTimers()
    const { saved, attaches } = configure()
    await addPairedReversePortForward({ environmentId: 'env-1', localPort: 8080, remotePort: 7000 })
    expect(attaches).toHaveLength(1)
    expect(attaches[0]!.targets).toEqual([{ remotePort: 7000, localPort: 8080 }])
    expect(listPairedReversePortForwards('env-1')[0]!.status).toBe('listening')
    expect(saved.get('env-1')).toMatchObject({
      hostKeyFingerprint: runtimeHostKeyFingerprint('host-key-a')
    })

    attaches[0]!.drop()
    expect(listPairedReversePortForwards('env-1')[0]!.status).toBe('disconnected')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(attaches).toHaveLength(2)
    expect(listPairedReversePortForwards('env-1')[0]!.status).toBe('listening')

    await closePairedReversePortForwards('env-1')
    expect(attaches[1]!.close).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(attaches).toHaveLength(2)
    expect(listPairedReversePortForwards('env-1')[0]!.status).toBe('disconnected')

    await restorePairedReversePortForwards('env-1')
    expect(attaches).toHaveLength(3)
  })

  it('opens nothing for forwards saved for another machine paired under the same entry', async () => {
    const saved = new Map<string, unknown>([
      [
        'env-1',
        {
          hostKeyFingerprint: runtimeHostKeyFingerprint('host-key-old'),
          forwards: [{ id: 'old', localPort: 22, remotePort: 7000 }]
        }
      ]
    ])
    const { attaches } = configure(saved)
    await restorePairedReversePortForwards('env-1')
    expect(attaches).toHaveLength(0)
    expect(listPairedReversePortForwards('env-1')[0]!.status).toBe('failed')
  })
})
