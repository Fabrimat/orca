import { NETWORK_PORT_FORWARD_METHODS } from './network-port-forward'
import { NETWORK_REVERSE_PORT_FORWARD_METHODS } from './network-reverse-port-forward'

/** Both directions of a paired desktop's port forwards, loaded together. */
export const NETWORK_PORT_FORWARD_GROUP_METHODS = [
  ...NETWORK_PORT_FORWARD_METHODS,
  ...NETWORK_REVERSE_PORT_FORWARD_METHODS
]
