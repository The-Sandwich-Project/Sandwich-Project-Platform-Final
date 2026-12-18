import { apiRequest, ApiError } from '@/lib/queryClient';
import { DUPLICATE_COLLECTION_CODE } from '@shared/collection-checks';
import { formatDateForDisplay } from '@/lib/date-utils';

/** Thrown when someone chooses not to save a collection that was already logged. */
export class DuplicateCollectionNotSaved extends Error {
  constructor() {
    super('Not saved: this collection was already logged.');
    this.name = 'DuplicateCollectionNotSaved';
  }
}

function describeExisting(existing: any): string {
  const parts = [
    existing?.hostName,
    existing?.collectionDate ? formatDateForDisplay(existing.collectionDate) : null,
    typeof existing?.total === 'number' ? `${existing.total.toLocaleString()} sandwiches` : null,
  ].filter(Boolean);
  const by = existing?.createdByName ? `, entered by ${existing.createdByName}` : '';
  return `${parts.join(', ')}${by}`;
}

/**
 * Logs a sandwich collection. If the server says the same host, day and counts
 * are already logged, asks whether to save it again; saying no throws
 * DuplicateCollectionNotSaved (show it as a notice, not a failure).
 */
export async function submitCollection(data: Record<string, unknown>): Promise<any> {
  try {
    return await apiRequest('POST', '/api/sandwich-collections', data);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409 && error.data?.code === DUPLICATE_COLLECTION_CODE) {
      const ok = window.confirm(
        `This looks like it was already logged:\n\n${describeExisting(error.data.existing)}\n\nSave it again anyway?`
      );
      if (!ok) throw new DuplicateCollectionNotSaved();
      return await apiRequest('POST', '/api/sandwich-collections', { ...data, confirmDuplicate: true });
    }
    throw error;
  }
}
