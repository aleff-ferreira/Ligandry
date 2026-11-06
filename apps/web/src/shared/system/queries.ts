// Queries the system components share. The generated client types the storage document loosely, so the typed document
// of API_CONTRACT 4.13 is applied here once.
import { queryOptions } from '@tanstack/react-query';
import { api, unwrap } from '../api';
import type { StorageDoc } from './types';

export const storageQuery = () =>
  queryOptions({
    queryKey: ['ligandry', 'storage'] as const,
    queryFn: async (): Promise<StorageDoc> => unwrap(await api.GET('/api/storage')) as unknown as StorageDoc,
    staleTime: 30_000,
  });
