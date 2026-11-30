import { BrowserWindow, ipcMain } from 'electron'
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL,
  type RuntimeEnvironmentReversePortForwardsChanged
} from '../../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'
import type { Store } from '../../../persistence/loading-store/store'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  addPairedReversePortForward,
  configurePairedReversePortForwards,
  listPairedReversePortForwards,
  removePairedReversePortForward,
  updatePairedReversePortForward
} from '../../../ports/paired-reverse-forwards/paired-reverse-port-forwards'

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const ReverseForwardSpec = lazyZodSchema(() =>
  z.object({
    environmentId: z.string().trim().min(1).max(256),
    localPort: Port,
    remotePort: Port,
    label: z.string().max(256).optional()
  })
)
const ForwardId = lazyZodSchema(() => z.string().min(1).max(64))

/** Reverse forwards are made only from this renderer's gestures; paired servers have no route here. */
export function registerRuntimeEnvironmentReversePortForwardHandlers(options: {
  store: Pick<Store, 'getPairedReversePortForwards' | 'setPairedReversePortForwards'>
  resolveConnection: (environmentId: string) => Promise<PairedRuntimeConnection>
}): void {
  configurePairedReversePortForwards({
    resolveConnection: options.resolveConnection,
    onChanged: publishReversePortForwardsChanged,
    saved: {
      all: () => options.store.getPairedReversePortForwards(),
      set: (environmentId, record) =>
        options.store.setPairedReversePortForwards(environmentId, record)
    }
  })
  ipcMain.handle('runtimeEnvironments:listReversePortForwards', () =>
    listPairedReversePortForwards()
  )
  ipcMain.handle('runtimeEnvironments:addReversePortForward', (_event, input: unknown) =>
    addPairedReversePortForward(ReverseForwardSpec.parse(input))
  )
  ipcMain.handle('runtimeEnvironments:updateReversePortForward', (_event, input: unknown) =>
    updatePairedReversePortForward(ReverseForwardSpec.extend({ id: ForwardId }).parse(input))
  )
  ipcMain.handle('runtimeEnvironments:removeReversePortForward', (_event, input: unknown) =>
    removePairedReversePortForward(z.object({ id: ForwardId }).parse(input).id)
  )
}

function publishReversePortForwardsChanged(environmentId: string): void {
  const payload: RuntimeEnvironmentReversePortForwardsChanged = {
    environmentId,
    forwards: listPairedReversePortForwards(environmentId)
  }
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) {
      continue
    }
    try {
      window.webContents.send(RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL, payload)
    } catch {
      // A renderer can disappear between isDestroyed() and send().
    }
  }
}
