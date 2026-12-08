const crypto = require('crypto');
const {
  PROVIDER_IDS,
  PROVIDER_ERROR_CODES,
  InventoryProviderError,
  assertInventoryProvider,
} = require('./InventoryProvider');
const { LocalInventoryProvider } = require('./LocalInventoryProvider');
const { EtsInventoryProvider } = require('./EtsInventoryProvider');

class InventoryRegistry {
  constructor(initialProviders = []) {
    this.providers = new Map();
    for (const provider of initialProviders) {
      this.register(provider);
    }
  }

  register(provider) {
    assertInventoryProvider(provider);
    const id = provider.getProviderId();
    if (typeof id !== 'string' || !id.trim()) {
      throw new InventoryProviderError(
        'Inventory provider must declare a non-empty providerId.',
        PROVIDER_ERROR_CODES.VALIDATION
      );
    }
    this.providers.set(id.trim().toLowerCase(), provider);
    return provider;
  }

  get(providerId = PROVIDER_IDS.LOCAL) {
    if (providerId === undefined || providerId === null || providerId === '') {
      return this.providers.get(PROVIDER_IDS.LOCAL);
    }
    if (typeof providerId !== 'string') {
      throw new InventoryProviderError(
        'Inventory provider identifier must be a string.',
        PROVIDER_ERROR_CODES.VALIDATION
      );
    }

    const normalizedId = providerId.trim().toLowerCase();
    const provider = this.providers.get(normalizedId);
    if (!provider) {
      throw new InventoryProviderError(
        `Inventory provider "${normalizedId}" is not registered.`,
        PROVIDER_ERROR_CODES.VALIDATION,
        { providerId: normalizedId }
      );
    }
    return provider;
  }

  listSummaries() {
    return [...this.providers.values()].map((provider) => ({
      providerId: provider.getProviderId(),
      capabilities: provider.getCapabilities(),
    }));
  }
}

const defaultInventoryRegistry = new InventoryRegistry([
  new LocalInventoryProvider(),
  new EtsInventoryProvider(),
]);

const getInventoryProvider = (providerId = PROVIDER_IDS.LOCAL) =>
  defaultInventoryRegistry.get(providerId);

const listInventoryProviders = () =>
  defaultInventoryRegistry.listSummaries();

/**
 * Deterministic attempt scope key across multiple inventory providers so retries
 * never collide across users, providers, or trips.
 */
const buildProviderScopedAttemptKey = ({ userId, providerId = PROVIDER_IDS.LOCAL, tripId, idempotencyKey }) => {
  if (!userId || !tripId || !idempotencyKey) {
    throw new InventoryProviderError(
      'userId, tripId, and idempotencyKey are required to scope a booking attempt.',
      PROVIDER_ERROR_CODES.VALIDATION,
      { providerId }
    );
  }
  const normalized = `${String(providerId).trim().toLowerCase()}:${String(userId)}:${String(tripId)}:${String(idempotencyKey).trim()}`;
  return crypto.createHash('sha256').update(normalized).digest('hex');
};

module.exports = {
  InventoryRegistry,
  defaultInventoryRegistry,
  getInventoryProvider,
  listInventoryProviders,
  buildProviderScopedAttemptKey,
};
