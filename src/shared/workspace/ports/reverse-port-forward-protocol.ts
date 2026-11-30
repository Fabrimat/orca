import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

/** Server ports one desktop may hold open on one paired server. */
export const REVERSE_PORT_FORWARD_MAX_LISTENERS = 16

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const Generation = lazyZodSchema(() => z.number().int().min(1).max(0xffff_ffff))

// The attach names only the server ports: where each stream lands on the desktop never crosses the wire.
export const NetworkReversePortForwardAttachParams = lazyZodSchema(() =>
  z
    .object({
      listeners: z
        .array(z.object({ remotePort: Port }).strict())
        .min(1)
        .max(REVERSE_PORT_FORWARD_MAX_LISTENERS)
    })
    .strict()
    .refine(
      (params) =>
        new Set(params.listeners.map((listener) => listener.remotePort)).size ===
        params.listeners.length,
      { message: 'Each server port may be listed once' }
    )
)
export type NetworkReversePortForwardAttach = z.infer<typeof NetworkReversePortForwardAttachParams>

/** What became of one requested server port. */
export type ReversePortForwardListenerStatus = 'listening' | 'port_in_use' | 'failed'

export const NetworkReversePortForwardEvent = lazyZodSchema(() =>
  z.discriminatedUnion('type', [
    z.object({
      type: z.literal('ready'),
      tunnelGeneration: Generation,
      listeners: z
        .array(
          z.object({
            remotePort: Port,
            status: z.enum(['listening', 'port_in_use', 'failed'])
          })
        )
        .max(REVERSE_PORT_FORWARD_MAX_LISTENERS)
    }),
    z.object({ type: z.literal('closed'), tunnelGeneration: Generation })
  ])
)
export type NetworkReversePortForwardEventValue = z.infer<typeof NetworkReversePortForwardEvent>
