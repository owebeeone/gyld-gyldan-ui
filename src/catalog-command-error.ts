export class GyldCommandError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
    this.name = 'GyldCommandError';
  }
}

export class CatalogChannelUnavailable extends GyldCommandError {
  constructor() {
    super('unavailable', 'The Gyldan channel is unavailable.');
  }
}
