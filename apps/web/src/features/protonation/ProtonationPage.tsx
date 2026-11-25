import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '@tanstack/react-router';
import { InputPanel } from './InputPanel';
import { finishTransfer, transferredDrawing } from './sketchTransfer';
import { Report } from './Report';
import { apiRoot, charge, label, pathFor, request, type Analysis, type Search } from './model';

export function ProtonationPage() {
  const search = useSearch({ strict: false }) as Search;
  const navigate = useNavigate();
  const client = useQueryClient();
  const [initial, setInitial] = useState<Analysis>();
  const [editMol, setEditMol] = useState<string>();
  const inputMol = editMol ?? (search.from === 'sketch' ? transferredDrawing() : undefined);
  const query = useQuery({
    queryKey: ['protonation', search.analysis],
    enabled: !!search.analysis,
    staleTime: Infinity,
    retry: false,
    queryFn: ({ signal }) => request<Analysis>(pathFor(search.analysis!), undefined, signal),
  });
  const recent = useQuery({
    queryKey: ['protonation-recent'],
    enabled: !search.analysis,
    queryFn: () =>
      request<{ id: string; name: string; ph: number; states: number; charge: number; parent: string; basis?: string; conditional_ph?: number | null }[]>(
        apiRoot + '/analyses',
      ),
  });
  function complete(doc: Analysis) {
    client.setQueryData(['protonation', doc.id], doc);
    void client.invalidateQueries({ queryKey: ['protonation-recent'] });
    setInitial(undefined);
    setEditMol(undefined);
    if (search.from === 'sketch') finishTransfer();
    void navigate({ to: '/protonation', search: { ...search, from: undefined, analysis: doc.id } });
  }
  function edit(mol?: string) {
    setInitial(query.data);
    setEditMol(mol);
    void navigate({ to: '/protonation', search: { library: search.library, draft: search.draft } });
  }
  return (
    <main className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-5 py-6">
      <header className="space-y-1">
        <h1 className="page-title">{label('title')}</h1>
        <p className="text-sm text-ink-2">{label('intro')}</p>
      </header>
      {search.analysis ? (
        query.data ? (
          <Report
            key={query.data.id}
            doc={query.data}
            draft={search.draft}
            sourceLibrary={search.library}
            onEdit={edit}
            onCalculated={complete}
          />
        ) : query.error ? (
          <div role="alert">
            {query.error.message}{' '}
            <button className="underline" onClick={() => edit()}>
              {label('new_calculation')}
            </button>
          </div>
        ) : (
          <p role="status">{label('loading')}</p>
        )
      ) : (
        <InputPanel
          key={(initial?.id ?? '') + (inputMol ? 'sketch' : 'input') + (search.library ?? '')}
          library={search.library}
          initial={initial}
          editMol={inputMol}
          onCalculated={complete}
        />
      )}
      {!search.analysis && !!recent.data?.length && (
        <section className="panel space-y-2 p-4">
          <h2 className="font-semibold">{label('recent')}</h2>
          <ul className="space-y-1 text-sm">
            {recent.data.map((item) => (
              <li key={item.id}>
                <button
                  className="underline"
                  title={item.parent}
                  onClick={() => void navigate({ to: '/protonation', search: { ...search, analysis: item.id } })}
                >
                  {item.name} · {label('supplied_charge', { q: charge(item.charge) })} · pH {item.ph} ·{' '}
                  {label('states_count', { n: item.states })} · {label('basis_short_' + (item.basis ?? 'model'))}
                  {item.conditional_ph != null && item.conditional_ph !== 7.5 && ' · ' + label('site_reference', { ph: item.conditional_ph })}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
