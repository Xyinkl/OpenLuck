/** Errors that map 1:1 to an HTTP response. Never attach secrets or SQL to them. */
export class ApiError extends Error {
  constructor(status, code, message, options = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryable = options.retryable === true;
    this.details = options.details;
    this.headers = options.headers;
  }
}