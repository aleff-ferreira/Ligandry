// Queries the system components share: the storage document of API_CONTRACT 4.13, as the generated client types it.
import { queryOptions } from '@tanstack/react-query';
import { api, unwrap } from '../api';
import type { StorageDoc } from './types';

export const storageQuery = () =>
  queryOptions({
    queryKey: ['ligandry', 'storage'] as const,
    queryFn: async (): Promise<StorageDoc> => unwrap(await api.GET('/api/storage')),
    staleTime: 30_000,
  });
