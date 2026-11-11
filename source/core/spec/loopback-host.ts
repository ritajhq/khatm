/**
 * A host that only ever reaches this machine, so plain http on it is safe:
 * `localhost`, `127.x.x.x`, `[::1]`, and the names that resolve to them,
 * `*.localhost` and `lvh.me` with its subdomains (a public domain whose every
 * record is 127.0.0.1, handy for subdomains that need real cookies).
 */
export class LoopbackHost {
  private static readonly NAMES = [
    /^localhost$/,
    /\.localhost$/,
    /^lvh\.me$/,
    /\.lvh\.me$/,
    /^127(\.\d{1,3}){3}$/,
    /^\[::1\]$/,
  ]

  static Matches(hostname: string): boolean {
    const host = hostname.toLowerCase()
    return LoopbackHost.NAMES.some((name) => name.test(host))
  }
}
