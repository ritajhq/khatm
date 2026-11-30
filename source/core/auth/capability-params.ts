import { SecretRef } from '@khatm/spec'
import { resolveSecret, type SecretSource } from './secrets.ts'

/**
 * The parameters an operator wrote for a capability, read as this worker
 * sees them: a parameter that is a reference reads from the environment or a
 * file, anything else is the value written.
 */
export class CapabilityParams {
  constructor(
    private readonly params: Readonly<Record<string, unknown>>,
    private readonly source: SecretSource,
  ) {}

  text(name: string): string {
    return String(this.value(name))
  }

  optionalText(name: string): string | undefined {
    return name in this.params ? this.text(name) : undefined
  }

  optionalNumber(name: string): number | undefined {
    return name in this.params ? Number(this.value(name)) : undefined
  }

  optionalFlag(name: string): boolean | undefined {
    return name in this.params ? this.params[name] === true : undefined
  }

  private value(name: string): unknown {
    const written = this.params[name]
    const ref = SecretRef.safeParse(written)
    return ref.success ? resolveSecret(ref.data, this.source) : written
  }
}
