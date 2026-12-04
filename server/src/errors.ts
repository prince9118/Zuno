export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "error",
  ) {
    super(message);
  }
}

export const notFound = (what: string) => new HttpError(404, `${what} not found`, "not_found");
export const badRequest = (message: string) => new HttpError(400, message, "bad_request");
export const forbidden = (message: string) => new HttpError(403, message, "forbidden");
