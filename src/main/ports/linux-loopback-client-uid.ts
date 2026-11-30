import { readFile } from 'node:fs/promises'
import { parseProcNetTcpEndpoint, parseProcNetTcpRow } from './linux-proc-net-tcp-rows'

// Electron-free, so orcad's listeners can check who connects as the desktop's do.

export type LoopbackEndpoint = { host: string; port: number }

type ReadProcNetTable = (path: string) => Promise<string>

const readProcNetTable: ReadProcNetTable = (path) => readFile(path, 'utf-8')

export function isLoopbackClientAddress(address: string | undefined): boolean {
  return (
    address === '::1' ||
    address?.startsWith('127.') === true ||
    address?.toLowerCase().startsWith('::ffff:127.') === true
  )
}

export function toLoopbackEndpoint(
  address: string | undefined,
  port: number | undefined
): LoopbackEndpoint | null {
  if (!address || !port) {
    return null
  }
  // An IPv4 connection may be reported v4-mapped; the owner tables list it as plain IPv4.
  const host = address.toLowerCase().startsWith('::ffff:') ? address.slice(7) : address
  return { host, port }
}

/** Uid of the socket whose local end is `client` and remote end is `listener`: the connecting side, not our accepted copy. */
export function findProcNetTcpClientUid(
  table: string,
  client: LoopbackEndpoint,
  listener: LoopbackEndpoint
): number | null {
  // Shared hosts list thousands of sockets; a native regex scan finds the candidate lines without walking every row.
  const candidates = new RegExp(
    `^ *\\d+: [0-9A-F]+:${toPortHex(client.port)} [0-9A-F]+:${toPortHex(listener.port)} .*$`,
    'gm'
  )
  for (const [line] of table.matchAll(candidates)) {
    const row = parseProcNetTcpRow(line)
    // Inode 0 is a TIME_WAIT or orphaned socket that no process holds any more.
    if (!row || row.inode === 0) {
      continue
    }
    const local = parseProcNetTcpEndpoint(row.localAddress)
    const remote = parseProcNetTcpEndpoint(row.remoteAddress)
    if (
      local?.port === client.port &&
      local.host === client.host &&
      remote?.port === listener.port &&
      remote.host === listener.host
    ) {
      return row.uid
    }
  }
  return null
}

/** The uid that holds the client end of a loopback connection; null when it isn't listed. */
export async function findLinuxLoopbackClientUid(
  client: LoopbackEndpoint,
  listener: LoopbackEndpoint,
  readTable: ReadProcNetTable = readProcNetTable
): Promise<number | null> {
  // The kernel pages these tables and can skip a row that moved mid-read, so look twice before refusing.
  for (let attempt = 0; attempt < 2; attempt++) {
    // A 4-tuple is unique across both tables; dual-stack clients appear in tcp6 as v4-mapped.
    for (const path of ['/proc/net/tcp', '/proc/net/tcp6']) {
      const uid = findProcNetTcpClientUid(await readTable(path), client, listener)
      if (uid !== null) {
        return uid
      }
    }
  }
  return null
}

/** Whether a connection accepted on a Linux loopback listener comes from this process's own user. */
export async function isOwnLinuxLoopbackClient(
  socket: {
    localAddress?: string
    localPort?: number
    remoteAddress?: string
    remotePort?: number
  },
  readTable: ReadProcNetTable = readProcNetTable,
  ownUid: number | undefined = process.getuid?.()
): Promise<boolean> {
  if (ownUid === undefined || !isLoopbackClientAddress(socket.remoteAddress)) {
    return false
  }
  const client = toLoopbackEndpoint(socket.remoteAddress, socket.remotePort)
  const listener = toLoopbackEndpoint(socket.localAddress, socket.localPort)
  if (!client || !listener) {
    return false
  }
  try {
    return (await findLinuxLoopbackClientUid(client, listener, readTable)) === ownUid
  } catch {
    return false
  }
}

function toPortHex(port: number): string {
  return port.toString(16).toUpperCase().padStart(4, '0')
}
