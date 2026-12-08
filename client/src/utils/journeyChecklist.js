export const JOURNEY_CHECKLIST_VERSION = 1;
export const JOURNEY_CHECKLIST_ITEMS = Object.freeze([
  { id: 'review-ticket', label: 'Review your bus ticket.' },
  { id: 'carry-identification', label: 'Carry valid identification.' },
  { id: 'review-boarding-point', label: 'Review your boarding point.' },
  { id: 'review-departure', label: 'Review scheduled departure information.' },
  { id: 'review-food-pickup', label: 'Review food pickup instructions.', foodOnly: true },
]);

const recognizedIds = new Set(JOURNEY_CHECKLIST_ITEMS.map((item) => item.id));

export const createJourneyChecklistStorageKey = (userId, bookingId) => {
  const cleanUserId = typeof userId === 'string' ? userId.trim() : '';
  const cleanBookingId = typeof bookingId === 'string' ? bookingId.trim() : '';
  return cleanUserId && cleanBookingId
    ? `rw_journey_checklist_v1:${cleanUserId}:${cleanBookingId}`
    : '';
};

export const createEmptyJourneyChecklist = () =>
  Object.fromEntries(JOURNEY_CHECKLIST_ITEMS.map(({ id }) => [id, false]));

export const sanitizeJourneyChecklist = (value) => {
  const result = createEmptyJourneyChecklist();
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    value.version !== JOURNEY_CHECKLIST_VERSION ||
    !value.items ||
    typeof value.items !== 'object' ||
    Array.isArray(value.items)
  ) {
    return result;
  }

  for (const [id, completed] of Object.entries(value.items)) {
    if (recognizedIds.has(id) && typeof completed === 'boolean') {
      result[id] = completed;
    }
  }
  return result;
};

export const loadJourneyChecklist = (storage, key) => {
  const empty = createEmptyJourneyChecklist();
  if (!storage || !key) return { items: empty, storageAvailable: false };
  try {
    const raw = storage.getItem(key);
    if (!raw) return { items: empty, storageAvailable: true };
    try {
      return {
        items: sanitizeJourneyChecklist(JSON.parse(raw)),
        storageAvailable: true,
      };
    } catch {
      return { items: empty, storageAvailable: true };
    }
  } catch {
    return { items: empty, storageAvailable: false };
  }
};

export const saveJourneyChecklist = (storage, key, items) => {
  if (!storage || !key) return false;
  const safeItems = sanitizeJourneyChecklist({
    version: JOURNEY_CHECKLIST_VERSION,
    items,
  });
  try {
    storage.setItem(
      key,
      JSON.stringify({
        version: JOURNEY_CHECKLIST_VERSION,
        items: safeItems,
      })
    );
    return true;
  } catch {
    return false;
  }
};

export const resetJourneyChecklist = (storage, key) => {
  const empty = createEmptyJourneyChecklist();
  if (!storage || !key) return { items: empty, storageAvailable: false };
  try {
    storage.removeItem(key);
    return { items: empty, storageAvailable: true };
  } catch {
    return { items: empty, storageAvailable: false };
  }
};

export const getJourneyChecklistProgress = (items, visibleItemIds) => {
  const total = Array.isArray(visibleItemIds) ? visibleItemIds.length : 0;
  const completed = (Array.isArray(visibleItemIds) ? visibleItemIds : []).filter(
    (id) => items?.[id] === true
  ).length;
  return {
    completed,
    total,
    percentage: total ? Math.round((completed / total) * 100) : 0,
  };
};
