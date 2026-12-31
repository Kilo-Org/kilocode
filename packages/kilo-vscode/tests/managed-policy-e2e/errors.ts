export class RunnerError extends Error {
  constructor(
    readonly kind: "usage" | "setup",
    message: string,
  ) {
    super(message)
    this.name = "RunnerError"
  }
}

export class UsageError extends RunnerError {
  constructor(message: string) {
    super("usage", message)
    this.name = "UsageError"
  }
}

export class SetupError extends RunnerError {
  constructor(message: string) {
    super("setup", message)
    this.name = "SetupError"
  }
}
