/** One message a `FakeSmtpServer` took. */
export interface Delivered {
  readonly from: string
  readonly to: string[]
  /** Headers and body as they came over the wire, dot-unstuffed. */
  readonly data: string
}

/**
 * An SMTP server for tests: speaks just enough of the protocol (no TLS, no
 * authentication) to take what a mailer sends and keep it. Stands in for
 * Mailpit, which the demo runs for real.
 */
export class FakeSmtpServer {
  readonly delivered: Delivered[] = []
  private readonly listener: Deno.Listener
  private readonly serving: Promise<void>

  constructor() {
    this.listener = Deno.listen({ hostname: '127.0.0.1', port: 0 })
    this.serving = this.serve()
  }

  get port(): number {
    return (this.listener.addr as Deno.NetAddr).port
  }

  async close(): Promise<void> {
    this.listener.close()
    await this.serving
  }

  private async serve(): Promise<void> {
    try {
      for await (const connection of this.listener) {
        this.talk(connection).catch(() => {}).finally(() => {
          try {
            connection.close()
          } catch { /* already closed */ }
        })
      }
    } catch { /* closed */ }
  }

  private async talk(connection: Deno.Conn): Promise<void> {
    const decoder = new TextDecoder()
    const encoder = new TextEncoder()
    const say = (line: string) =>
      connection.write(encoder.encode(`${line}\r\n`))
    let pending = ''
    let from = ''
    let to: string[] = []
    let data: string | undefined

    await say('220 fake ESMTP')
    const buffer = new Uint8Array(4096)
    while (true) {
      const count = await connection.read(buffer)
      if (count === null) return
      pending += decoder.decode(buffer.subarray(0, count))

      while (true) {
        if (data !== undefined) {
          const end = pending.indexOf('\r\n.\r\n')
          if (end === -1) break
          data += pending.slice(0, end)
          pending = pending.slice(end + 5)
          this.delivered.push({
            from,
            to,
            data: data.replace(/\r\n\.\./g, '\r\n.'),
          })
          data = undefined
          await say('250 queued')
          continue
        }
        const newline = pending.indexOf('\r\n')
        if (newline === -1) break
        const line = pending.slice(0, newline)
        pending = pending.slice(newline + 2)
        const verb = line.slice(0, 4).toUpperCase()
        if (verb === 'EHLO' || verb === 'HELO') await say('250 fake')
        else if (verb === 'MAIL') {
          from = /<([^>]*)>/.exec(line)?.[1] ?? ''
          to = []
          await say('250 ok')
        } else if (verb === 'RCPT') {
          to.push(/<([^>]*)>/.exec(line)?.[1] ?? '')
          await say('250 ok')
        } else if (verb === 'DATA') {
          data = ''
          await say('354 go ahead')
        } else if (verb === 'QUIT') {
          await say('221 bye')
          return
        } else await say('250 ok')
      }
    }
  }
}
