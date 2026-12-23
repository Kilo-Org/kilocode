export type Rating = "up" | "down"

export interface RateInput {
  messageID: string
  sessionID: string
  next: Rating | null
}

export function buildFeedbackPayload(input: RateInput, previousRating?: Rating) {
  return {
    target: { sessionID: input.sessionID, messageID: input.messageID },
    properties: { rating: input.next ?? "cleared", ...(previousRating && { previousRating }) },
  }
}
