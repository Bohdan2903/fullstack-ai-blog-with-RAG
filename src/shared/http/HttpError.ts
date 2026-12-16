// An error with an HTTP status and a message that is safe to show to the client.
// errorHandler.ts turns it into `{ message }` with that status.
export default class HttpError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}
