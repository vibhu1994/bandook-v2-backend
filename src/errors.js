// =====================================================================
// HttpError — an Error that also carries an HTTP status code.
// =====================================================================
// Anywhere in the code we can write:
//     throw new HttpError(404, 'Pack not found');
// and the error handler in server.js turns it into a proper HTTP response:
//     404  { "error": "Pack not found" }
// Like throwing a custom exception class in C++/Python and catching it at
// the top level.

class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;   // HTTP status, e.g. 400, 401, 404
    this.code = code;       // optional machine-readable tag for the frontend
  }
}

module.exports = { HttpError };
