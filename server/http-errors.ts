export class HttpError extends Error {
  constructor(public statusCode: number, public code: string, message: string) {
    super(message);
  }
}

export function missing(message: string) {
  return new HttpError(404, "not_found", message);
}

export function invalid(message: string) {
  return new HttpError(400, "invalid_request", message);
}
