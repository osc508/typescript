import type { InBand } from "./inband.ts"
import type { Transport, TransportHandler } from "./transport.ts"

/**
 * Uses the terminal itself where it supports the protocol, and another transport, usually a socket, where it doesn't or
 * where a multiplexer in between drops the sequences.
 */
export class Auto implements Transport {
  readonly #inBand: InBand
  readonly #other: Transport
  #closed = false

  constructor(inBand: InBand, other: Transport) {
    this.#inBand = inBand
    this.#other = other
  }

  start(handler: TransportHandler) {
    this.#inBand.start(handler)
    void this.#inBand.supported.then((yes) => {
      if (!yes && !this.#closed) this.#other.start(handler)
    })
  }

  async close() {
    this.#closed = true
    await Promise.all([this.#inBand.close(), this.#other.close()])
  }
}
