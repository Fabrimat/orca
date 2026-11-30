import React, { useCallback, useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { ImeInput } from '@/lib/text-input/ime/ime-text-field'
import type { ReversePortForwardEntry } from '../../../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'

export type ReverseForwardDialogState =
  | { mode: 'closed' }
  | { mode: 'add'; environmentId: string }
  | { mode: 'edit'; entry: ReversePortForwardEntry }

const INPUT_CLASS =
  'block w-full mt-0.5 px-2 py-1.5 text-xs rounded border border-border bg-background text-foreground focus:outline-none focus:ring-1 focus:ring-ring'

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '')
}

export function ServerReverseForwardDialog({
  state,
  onClose
}: {
  state: ReverseForwardDialogState
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const isEdit = state.mode === 'edit'
  return (
    <Dialog
      open={state.mode !== 'closed'}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
    >
      <DialogContent showCloseButton={false} className="max-w-[340px]">
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t(
                  'auto.components.right.sidebar.PortsPanel.reverseDialogEditTitle',
                  'Edit Shared Port'
                )
              : t(
                  'auto.components.right.sidebar.PortsPanel.reverseDialogAddTitle',
                  'Share a Port with the Server'
                )}
          </DialogTitle>
          <DialogDescription>
            {t(
              'auto.components.right.sidebar.PortsPanel.reverseDialogDescription',
              "Processes of your user on the server reach this computer's 127.0.0.1 port through the server's own 127.0.0.1 port, while this computer is connected."
            )}
          </DialogDescription>
        </DialogHeader>
        {state.mode !== 'closed' && (
          <ReverseForwardForm
            key={state.mode === 'edit' ? `edit-${state.entry.id}` : `add-${state.environmentId}`}
            state={state}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function ReverseForwardForm({
  state,
  onClose
}: {
  state: Exclude<ReverseForwardDialogState, { mode: 'closed' }>
  onClose: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const entry = state.mode === 'edit' ? state.entry : null
  const [localPort, setLocalPort] = useState(entry ? String(entry.localPort) : '')
  const [remotePort, setRemotePort] = useState(entry ? String(entry.remotePort) : '')
  const [label, setLabel] = useState(entry?.label ?? '')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = useCallback(
    async (event: React.FormEvent) => {
      event.preventDefault()
      setError(null)
      const lPort = Number.parseInt(localPort, 10)
      const rPort = Number.parseInt(remotePort || localPort, 10)
      if (Number.isNaN(lPort) || lPort < 1 || lPort > 65535) {
        setError(
          translate(
            'auto.components.right.sidebar.PortsPanel.localPortOutOfRange',
            'Local port must be 1–65535'
          )
        )
        return
      }
      if (Number.isNaN(rPort) || rPort < 1 || rPort > 65535) {
        setError(
          translate(
            'auto.components.right.sidebar.PortsPanel.reverseServerPortOutOfRange',
            'Server port must be 1–65535'
          )
        )
        return
      }
      const api = window.api.runtimeEnvironments.reversePortForwards
      if (!api) {
        setError(
          translate(
            'auto.components.right.sidebar.PortsPanel.reverseUnavailable',
            'Sharing ports with a server is unavailable in this client.'
          )
        )
        return
      }
      setSubmitting(true)
      try {
        const change = { localPort: lPort, remotePort: rPort, label: label || undefined }
        await (state.mode === 'edit'
          ? api.update({ id: state.entry.id, environmentId: state.entry.environmentId, ...change })
          : api.add({ environmentId: state.environmentId, ...change }))
        onClose()
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
      setSubmitting(false)
    },
    [label, localPort, onClose, remotePort, state]
  )

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      <div className="space-y-2">
        <label className="block">
          <span className="text-[11px] text-muted-foreground">
            {t(
              'auto.components.right.sidebar.PortsPanel.reverseLocalPort',
              'Port on This Computer'
            )}
          </span>
          <ImeInput
            type="text"
            inputMode="numeric"
            value={localPort}
            onChange={(e) => setLocalPort(digitsOnly(e.target.value))}
            className={INPUT_CLASS}
            placeholder="8080"
            autoFocus
            required
          />
        </label>
        <label className="block">
          <span className="text-[11px] text-muted-foreground">
            {t('auto.components.right.sidebar.PortsPanel.reverseServerPort', 'Port on the Server')}
          </span>
          <ImeInput
            type="text"
            inputMode="numeric"
            value={remotePort}
            onChange={(e) => setRemotePort(digitsOnly(e.target.value))}
            className={INPUT_CLASS}
            placeholder={t(
              'auto.components.right.sidebar.PortsPanel.reverseSameAsLocal',
              'Same as this computer'
            )}
          />
        </label>
        <label className="block">
          <span className="text-[11px] text-muted-foreground">
            {t('auto.components.right.sidebar.PortsPanel.8dfed0a15c', 'Label (optional)')}
          </span>
          <ImeInput
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            className={INPUT_CLASS}
            placeholder={t(
              'auto.components.right.sidebar.PortsPanel.reverseLabelPlaceholder',
              'local-mcp'
            )}
          />
        </label>
      </div>

      {error && <div className="text-[11px] text-destructive">{error}</div>}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t('auto.components.right.sidebar.PortsPanel.3ea4a02a8f', 'Cancel')}
        </Button>
        <Button type="submit" size="sm" disabled={submitting || !localPort}>
          {state.mode === 'edit'
            ? t('auto.components.right.sidebar.PortsPanel.9079776663', 'Save')
            : t('auto.components.right.sidebar.PortsPanel.reverseShare', 'Share')}
        </Button>
      </div>
    </form>
  )
}
