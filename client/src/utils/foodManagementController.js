/**
 * Reusable synchronous-lock and channel-scoped monotonic-epoch async coordinator
 * for Admin/Operator food management views (Stops, Partners, Menus, Trip Config, Food Orders).
 *
 * Guarantees:
 * - Independent logical read channels (`channel`) do not invalidate each other on concurrent mount/pagination reads.
 * - Newer reads on the same channel supersede older reads on that channel cleanly.
 * - Mutations, scope changes, and lifecycle deactivation bump `globalInvalidationEpoch` so stale reads never overwrite newer state.
 * - Synchronous token-owned locks + `conflictsWith` rules enforce bidirectional mutual exclusion without async/React-state races.
 */
export const createManagementAsyncCoordinator = (initialScopeKey = 'default') => {
  let activeScopeKey = initialScopeKey;
  let mounted = true;
  let lifecycleGeneration = 0;
  let globalInvalidationEpoch = 0;
  let lockSeq = 0;

  const channelEpochs = new Map();
  const activeLocks = new Map(); // lockKey -> lockToken

  const bumpChannel = (channel = '__default__') => {
    const next = (channelEpochs.get(channel) || 0) + 1;
    channelEpochs.set(channel, next);
    return next;
  };

  const hasLockedPrefix = (prefix = '') => {
    if (!prefix) return false;
    for (const key of activeLocks.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  };

  const findConflictLock = (conflictsWith = []) => {
    if (!Array.isArray(conflictsWith) || conflictsWith.length === 0) return null;
    for (const rule of conflictsWith) {
      if (typeof rule !== 'string' || !rule) continue;
      if (rule.endsWith('*')) {
        const prefix = rule.slice(0, -1);
        for (const key of activeLocks.keys()) {
          if (key.startsWith(prefix)) return key;
        }
      } else if (activeLocks.has(rule)) {
        return rule;
      }
    }
    return null;
  };

  const activate = (scopeKey = activeScopeKey) => {
    mounted = true;
    lifecycleGeneration += 1;
    globalInvalidationEpoch += 1;
    if (scopeKey !== activeScopeKey) {
      activeScopeKey = scopeKey;
    }
    return globalInvalidationEpoch;
  };

  const deactivate = () => {
    mounted = false;
    lifecycleGeneration += 1;
    globalInvalidationEpoch += 1;
    activeLocks.clear();
  };

  const setScope = (nextScopeKey) => {
    if (nextScopeKey !== activeScopeKey) {
      activeScopeKey = nextScopeKey;
      lifecycleGeneration += 1;
      globalInvalidationEpoch += 1;
      activeLocks.clear();
    }
    return globalInvalidationEpoch;
  };

  const isCurrent = (
    expectedScope,
    expectedEpoch = null,
    channel = '__default__',
    expectedInvalidation = null,
    expectedLifecycleGen = null
  ) => {
    if (!mounted) return false;
    if (expectedScope !== undefined && expectedScope !== activeScopeKey) return false;
    if (expectedLifecycleGen !== null && expectedLifecycleGen !== lifecycleGeneration) return false;
    if (expectedInvalidation !== null && expectedInvalidation !== globalInvalidationEpoch) {
      return false;
    }
    if (expectedEpoch !== null && expectedEpoch !== (channelEpochs.get(channel) || 0)) {
      return false;
    }
    return true;
  };

  const isLocked = (lockKey = '__default__') => activeLocks.has(lockKey);

  const getState = () => ({
    activeScopeKey,
    mounted,
    lifecycleGeneration,
    readEpoch: globalInvalidationEpoch,
    globalInvalidationEpoch,
    activeLockCount: activeLocks.size,
  });

  const runRead = async ({
    scopeKey = activeScopeKey,
    channel = '__default__',
    signal,
    fetchFn,
  }) => {
    if (typeof fetchFn !== 'function') {
      throw new Error('fetchFn is required.');
    }

    const requestChannelEpoch = bumpChannel(channel);
    const startInvalidationEpoch = globalInvalidationEpoch;
    const startLifecycleGen = lifecycleGeneration;

    try {
      const response = await fetchFn({ signal });
      const currentChannelEpoch = channelEpochs.get(channel) || 0;
      const supersededByNewerRead = currentChannelEpoch !== requestChannelEpoch;

      if (
        signal?.aborted ||
        !isCurrent(
          scopeKey,
          requestChannelEpoch,
          channel,
          startInvalidationEpoch,
          startLifecycleGen
        )
      ) {
        return {
          ok: false,
          kind: signal?.aborted && currentChannelEpoch === requestChannelEpoch ? 'aborted' : 'stale',
          channel,
          epoch: requestChannelEpoch,
          supersededByNewerRead,
        };
      }

      return {
        ok: true,
        kind: 'loaded',
        channel,
        data: response?.data ?? response,
        message: response?.message || '',
        epoch: requestChannelEpoch,
      };
    } catch (error) {
      const currentChannelEpoch = channelEpochs.get(channel) || 0;
      const supersededByNewerRead = currentChannelEpoch !== requestChannelEpoch;

      if (error?.isAborted || signal?.aborted) {
        return {
          ok: false,
          kind: 'aborted',
          channel,
          epoch: requestChannelEpoch,
          supersededByNewerRead,
        };
      }
      if (
        !isCurrent(
          scopeKey,
          requestChannelEpoch,
          channel,
          startInvalidationEpoch,
          startLifecycleGen
        )
      ) {
        return {
          ok: false,
          kind: 'stale',
          channel,
          epoch: requestChannelEpoch,
          supersededByNewerRead,
        };
      }
      return {
        ok: false,
        kind: 'error',
        channel,
        status: error?.status ?? null,
        message: error?.message || 'Failed to load management data.',
        error,
        epoch: requestChannelEpoch,
      };
    }
  };

  const runMutation = async ({
    lockKey = '__default__',
    scopeKey = activeScopeKey,
    conflictsWith = [],
    mutateFn,
  }) => {
    if (typeof mutateFn !== 'function') {
      throw new Error('mutateFn is required.');
    }

    // Synchronous guard + conflict check + token lock acquisition with zero await gap
    if (!isCurrent(scopeKey)) {
      return { ok: false, kind: 'stale_scope', lockKey };
    }
    if (activeLocks.has(lockKey)) {
      return { ok: false, kind: 'blocked_in_flight', lockKey };
    }
    const conflictLockKey = findConflictLock(conflictsWith);
    if (conflictLockKey) {
      return {
        ok: false,
        kind: 'blocked_conflict',
        lockKey,
        conflictLockKey,
      };
    }

    const myLockToken = ++lockSeq;
    const startLifecycleGen = lifecycleGeneration;
    activeLocks.set(lockKey, myLockToken);

    try {
      const response = await mutateFn();
      // Bump invalidation epoch on mutation resolution so older reads cannot overwrite committed state
      globalInvalidationEpoch += 1;

      if (!isCurrent(scopeKey, null, '__default__', null, startLifecycleGen)) {
        return { ok: false, kind: 'stale_scope', lockKey };
      }

      return {
        ok: true,
        kind: 'committed',
        data: response?.data ?? response,
        message: response?.message || '',
        lockKey,
        epoch: globalInvalidationEpoch,
      };
    } catch (error) {
      globalInvalidationEpoch += 1;
      if (!isCurrent(scopeKey, null, '__default__', null, startLifecycleGen)) {
        return { ok: false, kind: 'stale_scope', lockKey };
      }

      return {
        ok: false,
        kind: 'error',
        status: error?.status ?? null,
        message: error?.message || 'Operation failed. Verify current server state before retrying.',
        error,
        lockKey,
        epoch: globalInvalidationEpoch,
      };
    } finally {
      if (activeLocks.get(lockKey) === myLockToken) {
        activeLocks.delete(lockKey);
      }
    }
  };

  return {
    activate,
    deactivate,
    setScope,
    isCurrent,
    isLocked,
    hasLockedPrefix,
    getState,
    runRead,
    runMutation,
  };
};
