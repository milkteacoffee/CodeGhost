import { getModelRoutingConfig } from './providerConfig';

export function reconnectAttemptLimit(enabled: boolean, configured: number, requested?: number): number {
  const explicit = getModelRoutingConfig().advanced?.attemptsPerProvider;
  const limit = enabled && !Number.isFinite(explicit) ? 5 : configured;
  return Math.max(1, Math.min(limit, Number.isFinite(requested) ? Math.trunc(requested!) : limit));
}

export function canReconnectInterrupted(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ((error as { errorResponseIncomplete?: boolean }).errorResponseIncomplete) return false;
  const message = error.message;
  if (/certificate|\bTLS\b|\bSSL\b/i.test(message)) return false;
  if (message.startsWith('API_')) return /^API_(?:408|5\d\d)(?:\b|:)/.test(message);
  if (/^(?:STREAM_|TRANSPORT_)/.test(message)) {
    return /^(?:STREAM_(?:INCOMPLETE|INTERRUPTED|IDLE_TIMEOUT)|TRANSPORT_(?:NETWORK|TIMEOUT))(?:\b|:)/.test(message);
  }
  return /failed to fetch|error sending request|network(?:error| request failed)|load failed|connection (?:reset|closed|refused)|timed out|dns error/i.test(message);
}
