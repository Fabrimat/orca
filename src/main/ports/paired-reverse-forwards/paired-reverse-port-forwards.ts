import { randomUUID } from 'node:crypto'
import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  readPairedServerSavedReversePortForwards,
  type PairedServerSavedReversePortForwards,
  type ReversePortForwardEntry,
  type SavedReversePortForward
} from '../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'
import { runtimeHostKeyFingerprint } from '../../ipc/runtime-environments/catalog/runtime-environment-host-key'
import { serializePortForwardChange } from '../../ipc/ssh/ssh-managed-port-forward-restore'
import type { PairedReversePortForwardAttach } from './paired-reverse-port-forward-attach'
import {
  assertReverseForwardFits,
  clearReverseForwardRetry,
  detachReverseForwards,
  liveReverseForwardServerIds,
  markAllReverseForwards,
  peekLiveReverseForwardServer,
  releaseLiveReverseForwardServer,
  reverseForwardEntries
} from './paired-reverse-port-forward-state'
import {
  attachReverseForwards,
  type ReverseForwardAttachContext
} from './paired-reverse-port-forward-attaching'

type ReverseForwardStore = {
  all: () => Readonly<Record<string, unknown>>
  set: (environmentId: string, record: PairedServerSavedReversePortForwards | null) => void
}

type PairedReversePortForwardsDeps = {
  resolveConnection: (environmentId: string) => Promise<PairedRuntimeConnection>
  onChanged: (environmentId: string) => void
  saved: ReverseForwardStore
  /** Builds the attach; tests swap in their own. */
  createAttach?: (
    options: ConstructorParameters<typeof PairedReversePortForwardAttach>[0]
  ) => Pick<PairedReversePortForwardAttach, 'start' | 'close'>
}

type ReverseForwardSpec = {
  environmentId: string
  localPort: number
  remotePort: number
  label?: string
}

let deps: PairedReversePortForwardsDeps | null = null

export function configurePairedReversePortForwards(next: PairedReversePortForwardsDeps): void {
  deps = next
}

export function listPairedReversePortForwards(environmentId?: string): ReversePortForwardEntry[] {
  const ids = environmentId ? [environmentId] : Object.keys(requireDeps().saved.all())
  return ids.flatMap((id) => reverseForwardEntries(id, savedForwards(id)))
}

export function addPairedReversePortForward(
  spec: ReverseForwardSpec
): Promise<ReversePortForwardEntry> {
  return serializePortForwardChange(changeKey(spec.environmentId), async () => {
    const hostKey = await requireReverseForwardableServer(spec.environmentId)
    const forwards = savedForwards(spec.environmentId)
    assertReverseForwardFits(forwards, spec.remotePort)
    const forward: SavedReversePortForward = {
      id: randomUUID(),
      localPort: spec.localPort,
      remotePort: spec.remotePort,
      ...(spec.label ? { label: spec.label } : {})
    }
    save(spec.environmentId, hostKey, [...forwards, forward])
    await attachReverseForwards(spec.environmentId, attachContext())
    return requireEntry(spec.environmentId, forward.id)
  })
}

export function updatePairedReversePortForward(
  spec: ReverseForwardSpec & { id: string }
): Promise<ReversePortForwardEntry> {
  return serializePortForwardChange(changeKey(spec.environmentId), async () => {
    const hostKey = await requireReverseForwardableServer(spec.environmentId)
    const forwards = savedForwards(spec.environmentId)
    if (!forwards.some((forward) => forward.id === spec.id)) {
      throw new Error(`Reverse port forward "${spec.id}" not found`)
    }
    const others = forwards.filter((forward) => forward.id !== spec.id)
    assertReverseForwardFits(others, spec.remotePort)
    save(
      spec.environmentId,
      hostKey,
      forwards.map((forward) =>
        forward.id === spec.id
          ? {
              id: spec.id,
              localPort: spec.localPort,
              remotePort: spec.remotePort,
              ...(spec.label ? { label: spec.label } : {})
            }
          : forward
      )
    )
    await attachReverseForwards(spec.environmentId, attachContext())
    return requireEntry(spec.environmentId, spec.id)
  })
}

export function removePairedReversePortForward(id: string): Promise<boolean> {
  const environmentId = Object.keys(requireDeps().saved.all()).find((candidate) =>
    savedForwards(candidate).some((forward) => forward.id === id)
  )
  if (!environmentId) {
    return Promise.resolve(false)
  }
  return serializePortForwardChange(changeKey(environmentId), async () => {
    const record = savedRecord(environmentId)
    if (!record?.forwards.some((forward) => forward.id === id)) {
      return false
    }
    const remaining = record.forwards.filter((forward) => forward.id !== id)
    save(environmentId, record.hostKeyFingerprint, remaining)
    if (remaining.length === 0) {
      stop(environmentId)
      publish(environmentId)
    } else {
      await attachReverseForwards(environmentId, attachContext())
    }
    return true
  })
}

/** A server came back: its saved reverse forwards open their ports there again. */
export function restorePairedReversePortForwards(environmentId: string): Promise<void> {
  if (savedForwards(environmentId).length === 0) {
    return Promise.resolve()
  }
  return serializePortForwardChange(changeKey(environmentId), async () => {
    const server = peekLiveReverseForwardServer(environmentId)
    if (server?.attach && !server.stopped) {
      return
    }
    if (server) {
      server.stopped = false
      server.retryCount = 0
    }
    await attachReverseForwards(environmentId, attachContext())
  })
}

/** The server's transport was replaced: drop the attach and open its ports again on a new socket. */
export function resetPairedReversePortForwards(environmentId: string): void {
  const server = peekLiveReverseForwardServer(environmentId)
  if (!server?.attach || server.stopped) {
    return
  }
  void serializePortForwardChange(changeKey(environmentId), () =>
    attachReverseForwards(environmentId, attachContext())
  )
}

/** A person disconnected the server: its ports there close until it reconnects. */
export function closePairedReversePortForwards(environmentId: string): Promise<void> {
  return serializePortForwardChange(changeKey(environmentId), async () => {
    stop(environmentId)
    publish(environmentId)
  })
}

/** A person removed the pairing: its reverse forwards close and are never reopened. */
export function forgetPairedReversePortForwards(environmentId: string): Promise<void> {
  return serializePortForwardChange(changeKey(environmentId), async () => {
    stop(environmentId)
    releaseLiveReverseForwardServer(environmentId)
    deps?.saved.set(environmentId, null)
    publish(environmentId)
  })
}

export function pairedReversePortForwardEnvironmentIds(): string[] {
  return [...new Set([...liveReverseForwardServerIds(), ...Object.keys(deps?.saved.all() ?? {})])]
}

export function closeAllPairedReversePortForwards(): void {
  for (const environmentId of liveReverseForwardServerIds()) {
    stop(environmentId)
    releaseLiveReverseForwardServer(environmentId)
  }
}

function stop(environmentId: string): void {
  const server = peekLiveReverseForwardServer(environmentId)
  if (!server) {
    return
  }
  server.generation += 1
  server.stopped = true
  clearReverseForwardRetry(server)
  detachReverseForwards(server)
  markAllReverseForwards(server, 'disconnected')
}

function requireEntry(environmentId: string, id: string): ReversePortForwardEntry {
  const entry = reverseForwardEntries(environmentId, savedForwards(environmentId)).find(
    (candidate) => candidate.id === id
  )
  if (!entry) {
    throw new Error(`Reverse port forward "${id}" not found`)
  }
  return entry
}

/** Refuses a removed or disconnected server; returns its host key digest, after forgetting forwards
 *  made for another machine paired under the same entry. */
async function requireReverseForwardableServer(environmentId: string): Promise<string> {
  const connection = await requireDeps().resolveConnection(environmentId)
  const hostKey = runtimeHostKeyFingerprint(connection.hostPublicKeyB64)
  const record = savedRecord(environmentId)
  if (record && record.hostKeyFingerprint !== hostKey) {
    stop(environmentId)
    requireDeps().saved.set(environmentId, null)
  }
  return hostKey
}

function save(
  environmentId: string,
  hostKeyFingerprint: string,
  forwards: SavedReversePortForward[]
): void {
  requireDeps().saved.set(environmentId, forwards.length ? { hostKeyFingerprint, forwards } : null)
}

function publish(environmentId: string): void {
  deps?.onChanged(environmentId)
}

function requireDeps(): PairedReversePortForwardsDeps {
  if (!deps) {
    throw new Error('Reverse port forwarding is not ready')
  }
  return deps
}

function changeKey(environmentId: string): string {
  return `runtime-reverse:${environmentId}`
}

function savedRecord(environmentId: string): PairedServerSavedReversePortForwards | null {
  const raw = deps?.saved.all()[environmentId]
  return raw === undefined ? null : readPairedServerSavedReversePortForwards(raw)
}

function savedForwards(environmentId: string): SavedReversePortForward[] {
  return savedRecord(environmentId)?.forwards ?? []
}

function attachContext(): ReverseForwardAttachContext {
  const current = requireDeps()
  return {
    forwards: savedForwards,
    hostKey: (environmentId) => savedRecord(environmentId)?.hostKeyFingerprint,
    resolveConnection: current.resolveConnection,
    createAttach: current.createAttach,
    publish,
    queue: (environmentId, change) =>
      void serializePortForwardChange(changeKey(environmentId), change)
  }
}
