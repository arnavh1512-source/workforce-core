/** Base class so callers can tell infrastructure errors from bugs. */
export class WorkforceError extends Error {
  readonly code: string;
  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "WorkforceError";
    this.code = code;
  }
}

export class ConfigError extends WorkforceError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("config_error", message, options);
    this.name = "ConfigError";
  }
}
