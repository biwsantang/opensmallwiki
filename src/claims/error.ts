export class ClaimsError extends Error {
  constructor(
    message: string,
    readonly code = "invalid",
  ) {
    super(message)
  }
}
