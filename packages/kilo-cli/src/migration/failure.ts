/** A failure of the move with a stable code that clients label in their own copy, and the contract's error data. */
export class MigrationFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}
