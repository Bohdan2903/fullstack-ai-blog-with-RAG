// One problem with a request field, e.g. { field: 'password', message: 'At least 8 characters' }.
export interface FieldError {
  field: string;
  message: string;
}

// An error with an HTTP status and a message that is safe to show to the client.
// errorHandler.ts turns it into `{ message }` (plus `errors` for field validation) with that status.
export default class HttpError extends Error {
  status: number;
  errors?: FieldError[];

  constructor(status: number, message: string, errors?: FieldError[]) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.errors = errors;
  }
}
