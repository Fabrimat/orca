/** This computer's ports that a paired server reaches on its own loopback; desktop-only. */
import { ipcRenderer } from 'electron'
import {
  RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL,
  type ReversePortForwardEntry,
  type RuntimeEnvironmentReversePortForwardsChanged
} from '../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'

type RuntimeReversePortForwardSpec = {
  environmentId: string
  localPort: number
  remotePort: number
  label?: string
}

export type RuntimeReversePortForwardsPreloadApi = {
  list: () => Promise<ReversePortForwardEntry[]>
  add: (args: RuntimeReversePortForwardSpec) => Promise<ReversePortForwardEntry>
  update: (args: RuntimeReversePortForwardSpec & { id: string }) => Promise<ReversePortForwardEntry>
  remove: (args: { id: string }) => Promise<boolean>
  onChanged: (callback: (event: RuntimeEnvironmentReversePortForwardsChanged) => void) => () => void
}

export const runtimeReversePortForwardsApi: RuntimeReversePortForwardsPreloadApi = {
  list: () => ipcRenderer.invoke('runtimeEnvironments:listReversePortForwards'),
  add: (args) => ipcRenderer.invoke('runtimeEnvironments:addReversePortForward', args),
  update: (args) => ipcRenderer.invoke('runtimeEnvironments:updateReversePortForward', args),
  remove: (args) => ipcRenderer.invoke('runtimeEnvironments:removeReversePortForward', args),
  onChanged: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      data: RuntimeEnvironmentReversePortForwardsChanged
    ): void => callback(data)
    ipcRenderer.on(RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL, listener)
    return () =>
      ipcRenderer.removeListener(
        RUNTIME_ENVIRONMENT_REVERSE_PORT_FORWARDS_CHANGED_CHANNEL,
        listener
      )
  }
}
