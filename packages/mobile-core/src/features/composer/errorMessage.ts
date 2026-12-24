/** What a failed command says to the person. */
export const errorMessage = (error: unknown, fallback = "The request failed."): string =>
  error instanceof Error && error.message.trim() ? error.message : fallback;
