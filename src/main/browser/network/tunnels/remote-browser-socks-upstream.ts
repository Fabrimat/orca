import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'

export function pipeUpstreamToClient(upstream: Duplex, socket: Socket): void {
  upstream.on('data', (chunk: Buffer) => {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    const accepted = socket.write(bytes, (error) => {
      if (!error && 'settleRead' in upstream && typeof upstream.settleRead === 'function') {
        upstream.settleRead(bytes.byteLength)
      }
    })
    if (!accepted) {
      upstream.pause()
    }
  })
  socket.on('drain', () => upstream.resume())
  upstream.once('end', () => socket.end())
}

/** Joins an accepted loopback connection to its tunnel stream until either side closes. */
export function spliceSocketToUpstream(socket: Socket, upstream: Duplex): void {
  upstream.once('error', () => socket.destroy())
  // After a clean end the socket still flushes the response; only an abrupt close cuts it.
  upstream.once('close', () => {
    if (!socket.writableEnded) {
      socket.destroy()
    }
  })
  socket.once('close', () => upstream.destroy())
  socket.pipe(upstream)
  pipeUpstreamToClient(upstream, socket)
  socket.resume()
}
