/** Redis (and so every queue) is switched off by REDIS_ENABLED=false, or cannot be reached. */
export class QueueUnavailableError extends Error {
  constructor(message = 'Queues are not available: Redis is switched off.') {
    super(message);
    this.name = 'QueueUnavailableError';
  }
}
