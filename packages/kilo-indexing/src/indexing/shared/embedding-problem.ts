export class EmbeddingProblem extends Error {
  constructor(message: string, readonly retryAfterSeconds?: number) {
    super(message)
  }
}
