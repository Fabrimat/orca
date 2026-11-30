import React, { useCallback, useEffect, useState } from 'react'
import { ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type {
  ReversePortForwardEntry,
  ReversePortForwardStatus
} from '../../../../../shared/remote-runtime/host-catalog/paired-server-reverse-port-forwards'
import {
  ServerReverseForwardDialog,
  type ReverseForwardDialogState
} from './server-reverse-forward-dialog'

/** This computer's reverse forwards to one paired server, kept current from main. */
function useServerReverseForwards(environmentId: string): ReversePortForwardEntry[] {
  const [forwards, setForwards] = useState<ReversePortForwardEntry[]>([])
  useEffect(() => {
    const api = window.api.runtimeEnvironments.reversePortForwards
    if (!api) {
      return
    }
    let current = true
    let pushed = false
    const unsubscribe = api.onChanged((event) => {
      if (event.environmentId === environmentId) {
        pushed = true
        setForwards(event.forwards)
      }
    })
    void api
      .list()
      .then((entries) => {
        if (current && !pushed) {
          setForwards(entries.filter((entry) => entry.environmentId === environmentId))
        }
      })
      .catch((error) => console.error('Failed to read reverse port forwards:', error))
    return () => {
      current = false
      unsubscribe()
    }
  }, [environmentId])
  return forwards
}

export function ServerReverseForwardsSection({
  environmentId
}: {
  environmentId: string
}): React.JSX.Element {
  const t = useTranslate()
  const forwards = useServerReverseForwards(environmentId)
  const [collapsed, setCollapsed] = useState(false)
  const [dialog, setDialog] = useState<ReverseForwardDialogState>({ mode: 'closed' })

  return (
    <div className="px-3 pt-2" data-server-reverse-forwards="">
      <div className="mb-1 flex items-center gap-1">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 text-left"
          onClick={() => setCollapsed((value) => !value)}
          aria-expanded={!collapsed}
        >
          <ChevronRight
            size={12}
            className={cn('text-muted-foreground transition-transform', !collapsed && 'rotate-90')}
          />
          <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            {t(
              'auto.components.right.sidebar.PortsPanel.reverseSectionTitle',
              'Shared with Server'
            )}
          </span>
          {forwards.length > 0 && (
            <span className="ml-1 text-[10px] text-muted-foreground/60">{forwards.length}</span>
          )}
        </button>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={() => setDialog({ mode: 'add', environmentId })}
        >
          <Plus />
          {t('auto.components.right.sidebar.PortsPanel.a103dae837', 'Add')}
        </Button>
      </div>
      {!collapsed &&
        (forwards.length > 0 ? (
          forwards.map((entry) => (
            <ServerReverseForwardRow
              key={entry.id}
              entry={entry}
              onEdit={() => setDialog({ mode: 'edit', entry })}
            />
          ))
        ) : (
          <p className="py-1 text-xs text-muted-foreground">
            {t(
              'auto.components.right.sidebar.PortsPanel.reverseSectionEmpty',
              "Share a port of this computer so the server's agents can reach it on the server's localhost."
            )}
          </p>
        ))}
      <ServerReverseForwardDialog state={dialog} onClose={() => setDialog({ mode: 'closed' })} />
    </div>
  )
}

function ServerReverseForwardRow({
  entry,
  onEdit
}: {
  entry: ReversePortForwardEntry
  onEdit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [removing, setRemoving] = useState(false)
  const handleRemove = useCallback(async () => {
    setRemoving(true)
    try {
      await window.api.runtimeEnvironments.reversePortForwards?.remove({ id: entry.id })
    } catch (error) {
      console.error('Failed to remove reverse port forward:', error)
    }
    setRemoving(false)
  }, [entry.id])
  const status = useReverseForwardStatusText(entry.status)

  return (
    <div className="group flex items-center gap-2 py-1 px-1 -mx-1 rounded hover:bg-accent/50 transition-colors">
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5">
          {entry.label && (
            <span className="text-xs font-medium text-foreground truncate">{entry.label}</span>
          )}
          <span
            className={cn(
              'text-xs text-muted-foreground truncate',
              !entry.label && 'text-foreground'
            )}
          >
            :{entry.localPort} →{' '}
            {t('auto.components.right.sidebar.PortsPanel.reverseServerPortShort', 'server')}:
            {entry.remotePort}
          </span>
        </div>
        <div
          className={cn(
            'text-[11px] truncate',
            entry.status === 'listening' || entry.status === 'connecting'
              ? 'text-muted-foreground/70'
              : 'text-destructive'
          )}
          title={entry.error}
        >
          {entry.status === 'failed' && entry.error ? entry.error : status}
        </div>
      </div>
      <div className="flex items-center gap-0.5 can-hover:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
        <button
          type="button"
          className="p-1 rounded hover:bg-accent transition-colors text-muted-foreground hover:text-foreground"
          onClick={onEdit}
          title={t('auto.components.right.sidebar.PortsPanel.b3548e59f4', 'Edit')}
        >
          <Pencil size={13} />
        </button>
        <button
          type="button"
          className={cn(
            'p-1 rounded hover:bg-accent transition-colors text-muted-foreground hover:text-foreground',
            removing && 'opacity-50'
          )}
          onClick={() => void handleRemove()}
          disabled={removing}
          title={t('auto.components.right.sidebar.PortsPanel.e740075063', 'Remove')}
        >
          <Trash2 size={13} />
        </button>
      </div>
    </div>
  )
}

function useReverseForwardStatusText(status: ReversePortForwardStatus): string {
  const t = useTranslate()
  switch (status) {
    case 'listening':
      return t(
        'auto.components.right.sidebar.PortsPanel.reverseStatusListening',
        'Open on the server'
      )
    case 'connecting':
      return t('auto.components.right.sidebar.PortsPanel.reverseStatusConnecting', 'Connecting...')
    case 'port_in_use':
      return t(
        'auto.components.right.sidebar.PortsPanel.reverseStatusPortInUse',
        'Server port already in use'
      )
    case 'failed':
      return t(
        'auto.components.right.sidebar.PortsPanel.reverseStatusFailed',
        'Could not open on the server'
      )
    case 'disconnected':
      return t(
        'auto.components.right.sidebar.PortsPanel.reverseStatusDisconnected',
        'Server disconnected'
      )
  }
}
