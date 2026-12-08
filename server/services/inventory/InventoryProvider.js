const { AppError } = require('../../utils/helpers');

const PROVIDER_IDS = Object.freeze({
  LOCAL: 'local',
  ETS: 'ets',
});

const PROVIDER_ERROR_CODES = Object.freeze({
  UNAVAILABLE: 'PROVIDER_UNAVAILABLE',
  TIMEOUT: 'PROVIDER_TIMEOUT',
  NOT_CONFIGURED: 'PROVIDER_NOT_CONFIGURED',
  UNSUPPORTED: 'PROVIDER_UNSUPPORTED_OPERATION',
  CONFLICT: 'INVENTORY_CONFLICT',
  NOT_FOUND: 'INVENTORY_NOT_FOUND',
  VALIDATION: 'INVENTORY_VALIDATION_ERROR',
});

const ERROR_STATUS_BY_CODE = Object.freeze({
  [PROVIDER_ERROR_CODES.UNAVAILABLE]: 503,
  [PROVIDER_ERROR_CODES.TIMEOUT]: 504,
  [PROVIDER_ERROR_CODES.NOT_CONFIGURED]: 503,
  [PROVIDER_ERROR_CODES.UNSUPPORTED]: 501,
  [PROVIDER_ERROR_CODES.CONFLICT]: 409,
  [PROVIDER_ERROR_CODES.NOT_FOUND]: 404,
  [PROVIDER_ERROR_CODES.VALIDATION]: 400,
});

class InventoryProviderError extends AppError {
  constructor(message, code = PROVIDER_ERROR_CODES.UNAVAILABLE, { providerId = 'unknown', statusCode } = {}) {
    super(message, statusCode || ERROR_STATUS_BY_CODE[code] || 503);
    this.code = code;
    this.providerId = providerId;
  }
}

const REQUIRED_PROVIDER_METHODS = [
  'getProviderId',
  'getCapabilities',
  'searchTrips',
  'getTripDetails',
  'getSeatLayout',
  'lockSeats',
  'releaseSeats',
  'releaseLockBatch',
  'reserveBookedSeats',
  'releaseBookedSeats',
];

/**
 * Base contract for RouteWise bus inventory providers.
 * Providers encapsulate trip discovery, seat layout, locking, and seat claim/release
 * while keeping payment verification, booking ownership, and user auth in core controllers.
 */
class BaseInventoryProvider {
  constructor(providerId) {
    this.providerId = providerId;
  }

  getProviderId() {
    return this.providerId;
  }

  getCapabilities() {
    return {
      configured: false,
      searchTrips: false,
      getTripDetails: false,
      getSeatLayout: false,
      lockSeats: false,
      releaseSeats: false,
      reserveBookedSeats: false,
      manageInventory: false,
    };
  }

  _unsupported(operation) {
    throw new InventoryProviderError(
      `Operation "${operation}" is not supported by provider "${this.providerId}".`,
      PROVIDER_ERROR_CODES.UNSUPPORTED,
      { providerId: this.providerId }
    );
  }

  async searchTrips() {
    this._unsupported('searchTrips');
  }

  async getTripDetails() {
    this._unsupported('getTripDetails');
  }

  async getSeatLayout() {
    this._unsupported('getSeatLayout');
  }

  async lockSeats() {
    this._unsupported('lockSeats');
  }

  async releaseSeats() {
    this._unsupported('releaseSeats');
  }

  async releaseLockBatch() {
    this._unsupported('releaseLockBatch');
  }

  async reserveBookedSeats() {
    this._unsupported('reserveBookedSeats');
  }

  async releaseBookedSeats() {
    this._unsupported('releaseBookedSeats');
  }
}

const assertInventoryProvider = (provider) => {
  if (!provider || typeof provider !== 'object') {
    throw new InventoryProviderError(
      'Invalid inventory provider instance.',
      PROVIDER_ERROR_CODES.UNAVAILABLE
    );
  }
  for (const methodName of REQUIRED_PROVIDER_METHODS) {
    if (typeof provider[methodName] !== 'function') {
      throw new InventoryProviderError(
        `Inventory provider is missing required method "${methodName}".`,
        PROVIDER_ERROR_CODES.UNAVAILABLE,
        { providerId: typeof provider.getProviderId === 'function' ? provider.getProviderId() : 'unknown' }
      );
    }
  }
  return provider;
};

module.exports = {
  PROVIDER_IDS,
  PROVIDER_ERROR_CODES,
  REQUIRED_PROVIDER_METHODS,
  InventoryProviderError,
  BaseInventoryProvider,
  assertInventoryProvider,
};
