// Query option factories (no React): one place for paths, keys and stale times (UX_SPEC 10.5).
import { queryOptions } from '@tanstack/react-query';
import type { components } from '../../../../../packages/api-client/schema';
import { api, unwrap } from './client';
import { STALE, keys } from './keys';

export type Schemas = components['schemas'];
export type SystemInfo = Schemas['SystemInfo'];
export type Capabilities = Schemas['Capabilities'];
export type StatusDoc = Schemas['Status'];
export type HomeDoc = Schemas['Home'];
export type SettingsDoc = Schemas['Settings'];
export type NetworkDoc = Schemas['NetworkState'];
export type RunSummary = Schemas['RunSummary'];
export type DraftSummary = Schemas['DraftSummary'];
export type EngineDescribe = Schemas['EngineDescribe'];
export type ComponentDoc = Schemas['Component'];
export type Sample = Schemas['Sample'];
export type ReceptorSummary = Schemas['ReceptorSummary'];
export type LibrarySummary = Schemas['LibrarySummary'];
export type HealthDoc = Schemas['Health'];

export const healthQuery = () =>
  queryOptions({
    queryKey: keys.health(),
    queryFn: async () => unwrap(await api.GET('/api/health')),
    staleTime: STALE.live,
    retry: false,
  });

export const systemQuery = () =>
  queryOptions({
    queryKey: keys.system(),
    queryFn: async () => unwrap(await api.GET('/api/system')),
    staleTime: STALE.system,
  });

export const statusQuery = (refetchInterval: number | false) =>
  queryOptions({
    queryKey: keys.status(),
    queryFn: async () => unwrap(await api.GET('/api/status')),
    staleTime: STALE.live,
    refetchInterval,
  });

export const homeQuery = () =>
  queryOptions({
    queryKey: keys.home(),
    queryFn: async () => unwrap(await api.GET('/api/home')),
    staleTime: STALE.live,
  });

export const networkQuery = () =>
  queryOptions({
    queryKey: keys.network(),
    queryFn: async () => unwrap(await api.GET('/api/network')),
    staleTime: STALE.system,
  });

export const settingsQuery = () =>
  queryOptions({
    queryKey: keys.settings(),
    queryFn: async () => unwrap(await api.GET('/api/settings')),
    staleTime: STALE.catalogue,
  });

export const enginesQuery = () =>
  queryOptions({
    queryKey: keys.engines(),
    queryFn: async () => unwrap(await api.GET('/api/engines')),
    staleTime: STALE.system,
  });

export const componentsQuery = () =>
  queryOptions({
    queryKey: keys.components(),
    queryFn: async () => unwrap(await api.GET('/api/components')),
    staleTime: STALE.system,
  });

export const runsQuery = () =>
  queryOptions({
    queryKey: keys.runs(),
    queryFn: async () => unwrap(await api.GET('/api/runs')),
    staleTime: STALE.live,
  });

export const draftsQuery = () =>
  queryOptions({
    queryKey: keys.drafts(),
    queryFn: async () => unwrap(await api.GET('/api/drafts')),
    staleTime: STALE.live,
  });

export const samplesQuery = () =>
  queryOptions({
    queryKey: keys.samples(),
    queryFn: async () => unwrap(await api.GET('/api/samples')),
    staleTime: STALE.catalogue,
  });

export const receptorsQuery = () =>
  queryOptions({
    queryKey: keys.receptors(),
    queryFn: async () => unwrap(await api.GET('/api/receptors')),
    staleTime: STALE.catalogue,
  });

export const receptorQuery = (id: string) =>
  queryOptions({
    queryKey: keys.receptor(id),
    queryFn: async () => unwrap(await api.GET('/api/receptors/{id}', { params: { path: { id } } })),
    staleTime: STALE.catalogue,
  });

export const librariesQuery = () =>
  queryOptions({
    queryKey: keys.libraries(),
    queryFn: async () => unwrap(await api.GET('/api/libraries')),
    staleTime: STALE.catalogue,
  });

export const libraryQuery = (id: string, page: { cursor?: string; limit?: number } = {}) =>
  queryOptions({
    queryKey: keys.library(id, page),
    queryFn: async () => unwrap(await api.GET('/api/libraries/{id}', { params: { path: { id }, query: page } })),
    staleTime: STALE.catalogue,
  });

export const installCurrentQuery = () =>
  queryOptions({
    queryKey: keys.installCurrent(),
    queryFn: async () => unwrap(await api.GET('/api/install/current')),
    staleTime: STALE.live,
  });
