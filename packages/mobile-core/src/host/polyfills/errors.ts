/** The `DOMException` shape callers check by `name`. */
export function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

export const abortError = () => namedError("AbortError", "This operation was aborted.");

export type ReportError = (error: unknown) => void;
