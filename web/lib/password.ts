export const PASSWORD_LENGTH = 12
export const PASSWORD_REQUIREMENTS =
  `Use at least ${PASSWORD_LENGTH} characters, including an uppercase letter, a lowercase letter, a number and a symbol.`

export function validPassword(value: unknown): value is string {
  return typeof value === 'string'
    && value.length >= PASSWORD_LENGTH
    && /[a-z]/.test(value)
    && /[A-Z]/.test(value)
    && /\d/.test(value)
    && /[\u0021-\u002F\u003A-\u0040\u005B-\u0060\u007B-\u007E]/.test(value)
}
