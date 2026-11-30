export class GyldCommandError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'GyldCommandError';
  }
}
