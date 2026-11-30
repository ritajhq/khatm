import { z } from 'zod'

/**
 * Who may create an account. `open` is how Better Auth behaves on its own;
 * `closed` leaves account creation to the operator, through `bootstrap` and
 * the admin operations; `admitted` lets a person register by proving they own
 * an email address that a service of the operator's says may register.
 */
export const SignUpMode = z.enum(['open', 'closed', 'admitted'], {
  error: (issue) =>
    `Unknown sign-up mode ${
      JSON.stringify(issue.input)
    }: this version of khatm supports "open", "closed" and "admitted"`,
})
export type SignUpMode = z.infer<typeof SignUpMode>

export const SignUpSpec = z.object({
  mode: SignUpMode.default('open'),
}).strict()
export type SignUpSpec = z.infer<typeof SignUpSpec>

export class SignUp {
  /**
   * What a manifest that never mentions sign-up gets. It is applied here,
   * not by the schema, so such a manifest keeps the digest it always had.
   */
  static readonly DEFAULT_MODE: SignUpMode = 'open'

  static ModeOf(spec: SignUpSpec | undefined): SignUpMode {
    return spec?.mode ?? SignUp.DEFAULT_MODE
  }
}
