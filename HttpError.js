// An error with an HTTP status and a message that is safe to show to the client.
// errorHandler.js turns it into `{ message }` with that status.
export default class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
  }
}
