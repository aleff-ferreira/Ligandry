// NEW.MOLECULES (UX_SPEC 4.3, route /screens/new/molecules): combinable molecule intake (upload, paste SMILES,
// peptide k-mers, example, saved sets, sandboxed folder picker), intake funnel & line-numbered problems, supplied-PDBQT
// notice, preview-before-apply optional filters, recorded-seed random subset, 3D shape choice, and virtualised table.
// Owner: W5, milestone M2.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  API_ORIGIN,
  UPLOAD_HEADERS,
  api,
  asAppError,
  keys,
  librariesQuery,
  libraryProblemsQuery,
  libraryQuery,
  settingsQuery,
  toAppError,
  unwrap,
  type FilterPreviewOut,
  type KmersPreview,
  type LibraryProblem,
  type LibrarySummary,
  type LigandRow,
  type LookupOut,
  type SelectionIn,
} from '../../../shared/api';
import { formatCount } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import {
  DecisionInbox,
  StepFrame,
  WhatIfCompare,
  isOpen,
  planField,
  settingMeta,
  useDecisionActions,
  useDefaults,
  useEngineNames,
  useWizard,
} from '../../../shared/plan';
import type { MarginNotes } from '../../../shared/shell';
import {
  Banner,
  Button,
  Checkbox,
  ChoiceCardGroup,
  ErrorPanel,
  EvidenceChip,
  FileDrop,
  Link as UiLink,
  NumberField,
  SeedInput,
  Select,
  SettingMeta,
  Skeleton,
  SmilesInput,
  Tag,
  TextArea,
  TextField,
  type ChoiceCardOption,
} from '../../../shared/ui';
import { MoleculeTable } from './MoleculeTable';
import {
  descriptorsPending,
  filterBlock,
  keyOfSetSelection,
  normalizeLibrarySummary,
  normalizeLigandPage,
  randomSelection,
  readSelection,
  rolePatch,
  saltOf,
  selectedOf,
  selectionTheSetMustHold,
  setHolds,
  setSelectionRequest,
  type MoleculeSourceKind,
  type SaltChoice,
} from './model';

const PAGE_BATCH = 200;
/** How often the page asks again while the properties of a set are being calculated. */
const PROPERTIES_POLL_MS = 1500;

/** The controls of a saved set: its molecules that hold a control role, as the server's rows say (a control is not a name the draft remembers; a run counts a name that holds no role as a binder). */
async function controlsOfSet(id: string): Promise<string[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = normalizeLigandPage(
      unwrap(await api.GET('/api/libraries/{id}', { params: { path: { id }, query: { filter: 'role in control_binder,control_nonbinder', limit: 1000, ...(cursor ? { cursor } : {}) } } })),
    );
    for (const row of page.rows) if (row.role) names.push(row.name);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return names;
}

export function NewMoleculesPage() {
  const queryClient = useQueryClient();
  const { draft, patch, planApi } = useWizard();
  const { plan } = planApi;
  const { answer } = useDecisionActions();
  const engineName = useEngineNames(plan);

  const libraries = useQuery(librariesQuery());
  const settings = useQuery(settingsQuery());

  const activeLibraryId = draft?.molecules?.library_id ?? null;

  const [source, setSource] = useState<MoleculeSourceKind>('saved');
  const userPickedSource = useRef(false);
  const [uploadFiles, setUploadFiles] = useState<File[]>([]);
  const [pasteName, setPasteName] = useState<string>('');
  const [smilesText, setSmilesText] = useState<string>('');
  const [lookupQuery, setLookupQuery] = useState<string>('');
  const [lookupResult, setLookupResult] = useState<LookupOut | null>(null);

  useEffect(() => {
    if (!userPickedSource.current && libraries.data && libraries.data.length === 0 && !activeLibraryId) {
      setSource('upload');
    }
  }, [libraries.data, activeLibraryId]);

  // Peptide k-mer builder state:
  const [fastaText, setFastaText] = useState<string>('');
  const [minLen, setMinLen] = useState<number | null>(3);
  const [maxLen, setMaxLen] = useState<number | null>(9);
  const [kmerStep, setKmerStep] = useState<number | null>(1);
  const [dedupeKmers, setDedupeKmers] = useState<boolean>(true);
  const [kmerPreview, setKmerPreview] = useState<KmersPreview | null>(null);

  // CSV column mapping state:
  const [mappingChoices, setMappingChoices] = useState<Record<string, { smiles: string; name: string }>>({});

  // Intake problems drawer/panel toggle:
  const [showProblems, setShowProblems] = useState<boolean>(false);

  // Subset & optional filter state (AC-NEW.MOLECULES-03, AC-NEW.MOLECULES-04). The selection is the draft's (F158): this screen's choice of what to use
  // from the set, which the saved set is made to agree with below.
  const currentSelection = readSelection(draft?.molecules?.selection);
  const [subsetMode, setSubsetMode] = useState<'all' | 'random'>(currentSelection?.kind === 'random' ? 'random' : 'all');
  const [sampleN, setSampleN] = useState<number | null>(currentSelection?.n ?? 50);
  const [sampleSeed, setSampleSeed] = useState<number>(currentSelection?.seed ?? 20260401);
  const [sampleSeedTyped, setSampleSeedTyped] = useState<boolean>(false);

  const [filterExpr, setFilterExpr] = useState<string>(currentSelection?.filter ?? '');
  // What a preview was made for: this set, this expression and this many molecules selected. Anything else on screen is not what it counted (F155).
  const [filterPreview, setFilterPreview] = useState<(FilterPreviewOut & { forKey: string }) | null>(null);

  useEffect(() => {
    setSubsetMode(currentSelection?.kind === 'random' ? 'random' : 'all');
    if (currentSelection?.kind === 'random') {
      if (currentSelection.n != null) setSampleN(currentSelection.n);
      if (currentSelection.seed != null) setSampleSeed(currentSelection.seed);
    }
    if (currentSelection?.filter) {
      setFilterExpr(currentSelection.filter);
    }
  }, [currentSelection?.kind, currentSelection?.n, currentSelection?.seed, currentSelection?.filter]);

  // Another set is another count: the expression and the preview of the last one are not carried over.
  useEffect(() => {
    setFilterPreview(null);
    setFilterExpr(readSelection(draft?.molecules?.selection)?.filter ?? '');
    // Only the set matters here; the draft's own filter is read again when it changes (above).
  }, [activeLibraryId]);

  // Shape seed state:
  const shapeChoice = draft?.molecules?.shape ?? 'keep_file_3d';
  const defaults = useDefaults();
  const shapeDefault = defaults.draft('molecules.shape');
  const shapeTitle = (shape: string): string => (shape === 'rebuild_all' ? copy('plan.molecules.shape.rebuild') : copy('plan.molecules.shape.keep'));
  const shapeSeed = draft?.molecules?.shape_seed ?? 1;
  // The starting shape is a setting with a default (4.3, 4.7): its edits are recorded, so that Undo and Reset take them back.
  const setShape = (shape: 'keep_file_3d' | 'rebuild_all', reset = false) =>
    patch(
      { molecules: { library_id: activeLibraryId, selection: draft?.molecules?.selection ?? null, controls: draft?.molecules?.controls ?? [], shape, shape_seed: shapeSeed } },
      settingMeta({ step: 'molecules', id: 'molecules:shape', label: copy('plan.molecules.shape.heading'), from: shapeTitle(shapeChoice), to: shapeTitle(shape), reset }),
    );
  const [shapeSeedTyped, setShapeSeedTyped] = useState<boolean>(false);

  // Table search and cursor pagination:
  const [searchText, setSearchText] = useState<string>('');
  const [extraRows, setExtraRows] = useState<LigandRow[]>([]);
  const [cursorOverride, setCursorOverride] = useState<string | undefined>(undefined);

  // Sandboxed local folder picker:
  const uploadRoots = settings.data?.storage.upload_roots ?? [];
  const [pickerRoot, setPickerRoot] = useState<string>('');
  const effectiveRoot = pickerRoot || uploadRoots[0]?.id || '';
  const browseQuery = useQuery({
    queryKey: ['storage-browse-mol', effectiveRoot],
    queryFn: async () => unwrap(await api.GET('/api/storage/browse', { params: { query: { root: effectiveRoot } } })),
    enabled: source === 'picker' && Boolean(effectiveRoot),
  });

  // Active library summary + first page:
  const pageQueryParams = useMemo(
    () => (searchText.trim() ? { limit: PAGE_BATCH, q: searchText.trim() } : { limit: PAGE_BATCH }),
    [searchText],
  );
  const activeLibQuery = useQuery({
    ...libraryQuery(activeLibraryId ?? '', pageQueryParams),
    enabled: Boolean(activeLibraryId),
  });

  // Reset extra paginated rows when library or search changes:
  useEffect(() => {
    setExtraRows([]);
    setCursorOverride(undefined);
  }, [activeLibraryId, searchText]);

  const listMatch = useMemo(
    () => (libraries.data ?? []).find((l) => l.id === activeLibraryId) ?? null,
    [libraries.data, activeLibraryId],
  );
  const summary = useMemo(
    () => normalizeLibrarySummary((activeLibQuery.data as Record<string, unknown> | undefined)?.id ? (activeLibQuery.data as LibrarySummary) : listMatch),
    [activeLibQuery.data, listMatch],
  );

  // What the saved set has to hold for this draft, and whether it does (F158); and whether a filter can be judged now (F155).
  const needFromSet = selectionTheSetMustHold(currentSelection);
  const needKey = keyOfSetSelection(activeLibraryId, needFromSet);
  const synced = !summary || setHolds(summary.selection, needFromSet);
  const block = summary ? filterBlock(summary, currentSelection, synced) : null;
  // Counted from what the set holds now, so that the mode on the screen and the count beside it can never come from two places.
  const selectedCount = summary ? (synced ? selectedOf(currentSelection, summary.selected) : summary.selected) : 0;

  const firstPage = useMemo(() => normalizeLigandPage(activeLibQuery.data), [activeLibQuery.data]);
  const combinedRows = useMemo(() => [...firstPage.rows, ...extraRows], [firstPage.rows, extraRows]);
  const nextCursor = cursorOverride !== undefined ? (cursorOverride || null) : firstPage.nextCursor;

  const problemsQuery = useQuery({
    ...libraryProblemsQuery(activeLibraryId ?? '', { limit: 100 }),
    enabled: Boolean(activeLibraryId && (showProblems || (summary?.problems ?? 0) > 0)),
    retry: false,
  });

  const problemRows: LibraryProblem[] = useMemo(() => {
    const d = problemsQuery.data as { rows?: LibraryProblem[] } | undefined;
    return Array.isArray(d?.rows) ? d.rows : [];
  }, [problemsQuery.data]);

  const inlineSmilesProblems = useMemo(
    () =>
      problemRows
        .filter((p): p is LibraryProblem & { line: number } => typeof p.line === 'number')
        .map((p) => ({ line: p.line, reason: p.reason })),
    [problemRows],
  );

  // Choosing another set: its controls are the molecules of that set that hold a control role (N067). The earlier controls are named for another set, so they are not
  // carried over by name (a run would count a name that holds no role there as a binder); the ones that are not controls in the new set are taken out, and the page says which.
  const [controlsNote, setControlsNote] = useState<{ names: string[]; unchecked: boolean } | null>(null);
  // Read when a set is chosen, not when the page draws: the callback keeps its identity (the margin notes below are built from it).
  const earlierControlsRef = useRef<string[]>([]);
  earlierControlsRef.current = draft?.molecules?.controls ?? [];
  const activeLibraryRef = useRef<string | null>(null);
  activeLibraryRef.current = activeLibraryId;
  const chooseLibrary = useCallback(
    async (id: string, doc?: LibrarySummary) => {
      if (doc) {
        void queryClient.invalidateQueries({ queryKey: keys.libraries() });
      }
      const earlierControls = earlierControlsRef.current;
      let controls = earlierControls;
      let unchecked = false;
      if (id !== activeLibraryRef.current) {
        try {
          controls = await controlsOfSet(id);
        } catch {
          controls = [];
          unchecked = true;
        }
      }
      const dropped = earlierControls.filter((name) => !controls.includes(name));
      setControlsNote(dropped.length > 0 ? { names: dropped, unchecked } : null);
      patch({
        molecules: {
          library_id: id,
          selection: null,
          controls,
          shape: shapeChoice,
          shape_seed: shapeSeed,
        },
      });
    },
    [patch, queryClient, shapeChoice, shapeSeed],
  );
  const selectLibrary = useCallback(
    (id: string, doc?: LibrarySummary) => {
      void chooseLibrary(id, doc);
    },
    [chooseLibrary],
  );

  // Mutations:
  const uploadMutation = useMutation({
    mutationFn: async (input: { files: File[]; name?: string }) => {
      const fd = new FormData();
      for (const f of input.files) fd.append('files', f, f.name);
      if (input.name?.trim()) fd.append('name', input.name.trim());
      const res = await fetch(`${API_ORIGIN}/api/libraries`, {
        method: 'POST',
        headers: UPLOAD_HEADERS,
        body: fd,
      });
      const json: unknown = await res.json();
      if (!res.ok) throw toAppError(res.status, json, API_ORIGIN);
      return (json && typeof json === 'object' && 'data' in json ? (json as { data: LibrarySummary }).data : json) as LibrarySummary;
    },
    onSuccess: (doc) => {
      const norm = normalizeLibrarySummary(doc);
      if (norm && norm.problems > 0) setShowProblems(true);
      selectLibrary(doc.id, doc);
    },
  });

  const lookupMutation = useMutation({
    mutationFn: async (query: string) =>
      unwrap(
        await api.POST('/api/libraries/lookup', {
          body: { query },
        }),
      ),
    onSuccess: (res) => {
      setLookupResult(res);
      const safeName = res.name.replace(/\s+/g, '_');
      const line = `${res.smiles} ${safeName}`;
      setSmilesText((prev) => (prev.trim() ? `${prev.trimEnd()}\n${line}` : line));
      if (!pasteName.trim()) {
        setPasteName(res.name);
      }
      setLookupQuery('');
    },
  });

  const kmerPreviewMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${API_ORIGIN}/api/libraries/kmers`, {
        method: 'POST',
        headers: { ...UPLOAD_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fasta: fastaText,
          min_len: minLen ?? 3,
          max_len: maxLen ?? 9,
          step: kmerStep ?? 1,
          remove_duplicates: dedupeKmers,
          preview: true,
        }),
      });
      const json: unknown = await res.json();
      if (!res.ok) throw toAppError(res.status, json, API_ORIGIN);
      return (json && typeof json === 'object' && 'data' in json ? (json as { data: KmersPreview }).data : json) as KmersPreview;
    },
    onSuccess: (prev) => setKmerPreview(prev),
  });

  const kmerBuildMutation = useMutation({
    mutationFn: async () => {
      const res = await fetch(`${API_ORIGIN}/api/libraries/kmers`, {
        method: 'POST',
        headers: { ...UPLOAD_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fasta: fastaText,
          min_len: minLen ?? 3,
          max_len: maxLen ?? 9,
          step: kmerStep ?? 1,
          remove_duplicates: dedupeKmers,
          preview: false,
          source_names: true,
        }),
      });
      const json: unknown = await res.json();
      if (!res.ok) throw toAppError(res.status, json, API_ORIGIN);
      return (json && typeof json === 'object' && 'data' in json ? (json as { data: LibrarySummary }).data : json) as LibrarySummary;
    },
    onSuccess: (doc) => selectLibrary(doc.id, doc),
  });

  const mappingMutation = useMutation({
    mutationFn: async () => {
      if (!activeLibraryId || !summary) throw new Error('No library');
      const payload = summary.needsMapping.map((m) => {
        const chosen = mappingChoices[m.file] ?? { smiles: m.suggestedSmiles, name: m.suggestedName };
        return {
          file: m.file,
          smiles_column: chosen.smiles,
          name_column: chosen.name || null,
        };
      });
      return unwrap(
        await api.POST('/api/libraries/{id}/mapping', {
          params: { path: { id: activeLibraryId } },
          body: payload,
        }),
      );
    },
    onSuccess: () => {
      if (activeLibraryId) void queryClient.invalidateQueries({ queryKey: keys.library(activeLibraryId, pageQueryParams) });
      void queryClient.invalidateQueries({ queryKey: keys.libraries() });
      planApi.refresh();
    },
  });

  const pickMutation = useMutation({
    mutationFn: async (entryPath: string) => {
      const doc = unwrap(await api.POST('/api/storage/pick', { body: { as: 'library', root: effectiveRoot, path: entryPath } }));
      return doc as LibrarySummary;
    },
    onSuccess: (doc) => selectLibrary(doc.id, doc),
  });

  // A change of the set (its selection, a salt choice) changes what the Plan loads: the sets, the table and the Plan are read again.
  const afterSetChange = () => {
    void queryClient.invalidateQueries({ queryKey: keys.libraries() });
    planApi.refresh();
  };

  // What a preview counted: the set it was made for, the expression and how many molecules the set had selected (F155).
  const previewKey = (expr: string) => `${activeLibraryId ?? ''}|${expr}|${summary?.selected ?? ''}`;
  const filterPreviewMutation = useMutation({
    mutationFn: async (expr: string) => {
      if (!activeLibraryId) throw new Error('No library');
      const out = unwrap(
        await api.POST('/api/libraries/{id}/filters/preview', {
          params: { path: { id: activeLibraryId } },
          body: { filter: expr },
        }),
      );
      return { ...out, forKey: previewKey(expr) };
    },
    onSuccess: (out) => setFilterPreview(out),
  });

  // The saved set is shared by every screen that uses it and the Plan reads the molecules it has selected, so it has to hold what this draft chose (F158):
  // everything, unless the draft has a filter (the Plan cannot evaluate one). A random sample is the draft's own and is never written to the set.
  const writeSelection = async (id: string, body: SelectionIn) => unwrap(await api.POST('/api/libraries/{id}/selection', { params: { path: { id } }, body }));
  const asked = useRef('');
  const selectionMutation = useMutation({
    mutationFn: async (choice: { kind: 'all' } | { kind: 'query'; filter: string } | { kind: 'random'; n: number; seed: number }) => {
      if (!activeLibraryId) throw new Error('No library');
      if (choice.kind !== 'random') return writeSelection(activeLibraryId, choice);
      return randomSelection(choice.n, choice.seed, await writeSelection(activeLibraryId, { kind: 'all' }));
    },
    onSuccess: (selDoc) => {
      patch({ molecules: { selection: selDoc } });
      asked.current = keyOfSetSelection(activeLibraryId, selectionTheSetMustHold(readSelection(selDoc)));
      afterSetChange();
    },
  });
  // The set is made to hold what the draft needs whenever it does not: another screen may have left it with a subset or a filter of its own.
  const matchSetMutation = useMutation({
    mutationFn: async (request: SelectionIn) => {
      if (!activeLibraryId) throw new Error('No library');
      return writeSelection(activeLibraryId, request);
    },
    onSuccess: afterSetChange,
  });
  useEffect(() => {
    if (synced) {
      asked.current = '';
      return;
    }
    if (!activeLibraryId || !draft || selectionMutation.isPending || matchSetMutation.isPending || asked.current === needKey) return;
    asked.current = needKey; // once for each difference: the next answer of the set says whether it holds now
    matchSetMutation.mutate(setSelectionRequest(needFromSet));
  }, [synced, activeLibraryId, draft?.id, needKey, selectionMutation.isPending, matchSetMutation.isPending]);

  // While the properties of a large set are being calculated the summary changes under the page: it is read again until they are there.
  const awaitingProperties = Boolean(activeLibraryId && summary && descriptorsPending(summary));
  useEffect(() => {
    if (!awaitingProperties) return;
    const timer = window.setInterval(() => void queryClient.invalidateQueries({ queryKey: keys.libraries() }), PROPERTIES_POLL_MS);
    return () => window.clearInterval(timer);
  }, [awaitingProperties, queryClient]);

  const loadMoreMutation = useMutation({
    mutationFn: async (cursor: string) => {
      if (!activeLibraryId) throw new Error('No library');
      const raw = await unwrap(
        await api.GET('/api/libraries/{id}', {
          params: { path: { id: activeLibraryId }, query: { limit: PAGE_BATCH, cursor, q: searchText.trim() || undefined } },
        }),
      );
      return normalizeLigandPage(raw);
    },
    onSuccess: (page) => {
      setExtraRows((prev) => [...prev, ...page.rows]);
      setCursorOverride(page.nextCursor ?? '');
    },
  });

  const roleMutation = useMutation({
    mutationFn: async ({ name, role }: { name: string; role: 'control_binder' | 'control_nonbinder' | null }) => {
      if (!activeLibraryId) throw new Error('No library');
      // The control names of the draft follow the role the server's row says it holds, never the one that was asked for.
      const row = unwrap(
        await api.PATCH('/api/libraries/{id}/ligands/{name}', {
          params: { path: { id: activeLibraryId, name } },
          body: rolePatch(role),
        }),
      );
      return { name, role: row?.role ?? null };
    },
    onSuccess: ({ name, role }) => {
      patch((current) => {
        const controls = new Set(current.molecules?.controls ?? []);
        if (role) controls.add(name);
        else controls.delete(name);
        return { molecules: { controls: [...controls] } };
      });
      if (activeLibraryId) void queryClient.invalidateQueries({ queryKey: keys.library(activeLibraryId, pageQueryParams) });
    },
  });

  // A salt or a mixture raises a visible choice, `[Keep the largest] [Reject]`, never a silent cut (UX_SPEC 4.3). The choice changes what the Plan
  // loads (the set's SMILES and its selection).
  const saltMutation = useMutation({
    mutationFn: async ({ name, choice }: { name: string; choice: SaltChoice }) => {
      if (!activeLibraryId) throw new Error('No library');
      return unwrap(
        await api.PATCH('/api/libraries/{id}/ligands/{name}', {
          params: { path: { id: activeLibraryId, name } },
          body: { salt_choice: choice },
        }),
      );
    },
    onSuccess: afterSetChange,
  });

  // The same answer for every entry that has none yet: the multi-piece entries of the whole set, page by page, then one request each.
  const [saltProgress, setSaltProgress] = useState<{ done: number; total: number } | null>(null);
  const saltAllMutation = useMutation({
    mutationFn: async (choice: SaltChoice) => {
      if (!activeLibraryId) throw new Error('No library');
      const undecided: string[] = [];
      let cursor: string | undefined;
      do {
        const page = normalizeLigandPage(
          unwrap(
            await api.GET('/api/libraries/{id}', {
              params: { path: { id: activeLibraryId }, query: { filter: 'flag has SALT', limit: 1000, ...(cursor ? { cursor } : {}) } },
            }),
          ),
        );
        for (const row of page.rows) if (saltOf(row)?.choice === null) undecided.push(row.name);
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      setSaltProgress({ done: 0, total: undecided.length });
      for (const [index, name] of undecided.entries()) {
        unwrap(
          await api.PATCH('/api/libraries/{id}/ligands/{name}', {
            params: { path: { id: activeLibraryId, name } },
            body: { salt_choice: choice },
          }),
        );
        setSaltProgress({ done: index + 1, total: undecided.length });
      }
      return undecided.length;
    },
    onSettled: afterSetChange,
  });

  const exampleLib = useMemo(
    () => (libraries.data ?? []).find((l) => l.id === 'lib-example' || Boolean((l as Record<string, unknown>).is_example)) ?? null,
    [libraries.data],
  );

  const notes = useMemo<MarginNotes>(
    () => ({
      about: copy('plan.molecules.about'),
      unsure: exampleLib
        ? {
            text: copy('plan.molecules.unsure'),
            useThisLabel: copy('plan.molecules.source.example'),
            onUseThis: () => {
              setSource('example');
              selectLibrary(exampleLib.id, exampleLib);
            },
          }
        : undefined,
    }),
    [exampleLib, selectLibrary],
  );

  const sourceOptions = useMemo<ChoiceCardOption[]>(() => {
    const opts: ChoiceCardOption[] = [
      {
        value: 'saved',
        title: copy('plan.molecules.source.saved'),
        consequence: copy('plan.molecules.source.saved_consequence'),
      },
      {
        value: 'upload',
        title: copy('plan.molecules.source.upload'),
        consequence: copy('plan.molecules.source.upload_consequence'),
      },
      {
        value: 'paste',
        title: copy('plan.molecules.source.paste'),
        consequence: copy('plan.molecules.source.paste_consequence'),
      },
      {
        value: 'kmers',
        title: copy('plan.molecules.source.kmers'),
        consequence: copy('plan.molecules.source.kmers_consequence'),
      },
      {
        value: 'example',
        title: copy('plan.molecules.source.example'),
        consequence: copy('plan.molecules.source.example_consequence'),
        disabledReason: !exampleLib && !libraries.isLoading ? copy('plan.molecules.no_saved') : undefined,
      },
    ];
    if (uploadRoots.length > 0) {
      opts.push({
        value: 'picker',
        title: copy('plan.molecules.source.picker'),
        consequence: copy('plan.molecules.source.picker_consequence'),
      });
    }
    return opts;
  }, [exampleLib, libraries.isLoading, uploadRoots.length]);

  const moleculeDecisions = useMemo(
    () => (plan?.decisions ?? []).filter((d) => d.step === 'molecules' && isOpen(d)),
    [plan?.decisions],
  );

  const actionError =
    uploadMutation.error ??
    kmerPreviewMutation.error ??
    kmerBuildMutation.error ??
    mappingMutation.error ??
    pickMutation.error ??
    filterPreviewMutation.error ??
    selectionMutation.error ??
    matchSetMutation.error ??
    roleMutation.error ??
    saltMutation.error ??
    saltAllMutation.error;
  const appErr = actionError ? asAppError(actionError) : null;

  const trimmedFilter = filterExpr.trim();
  const previewMatchesCurrent = Boolean(filterPreview && filterPreview.forKey === previewKey(trimmedFilter) && trimmedFilter.length > 0);
  // Why a filter cannot be checked or turned on now (F155): said once, beside each control that waits.
  const blockedText =
    block === 'pending'
      ? copy('plan.molecules.filters.pending')
      : block === 'unavailable'
        ? copy('plan.molecules.filters.unavailable')
        : block === 'syncing'
          ? copy('plan.molecules.filters.syncing')
          : block === 'on'
            ? copy('plan.molecules.filters.is_on')
            : undefined;
  const offline = Boolean(settings.data?.network?.work_offline);
  // The name typed for the lookup goes to PubChem, so the server refuses it (409 E_OFFLINE) while Work offline is on or Settings, Privacy, Compound lookup is off.
  // Said here, as the Target step says it for the PDB, so that the lookup is not offered when it cannot happen; `privacy.compound_lookup` is not in the generated types.
  const lookupPrivacyOff = (settings.data?.privacy as { compound_lookup?: boolean } | undefined)?.compound_lookup === false;
  const lookupBlocked = offline ? copy('plan.molecules.lookup_offline') : lookupPrivacyOff ? copy('plan.molecules.lookup_privacy_off') : undefined;
  const lookupErr = lookupMutation.error ? asAppError(lookupMutation.error) : null;

  return (
    <StepFrame
      step="molecules"
      title={copy('plan.molecules.title')}
      notes={notes}
      continueDisabledReason={activeLibraryId ? undefined : copy('plan.molecules.continue_missing')}
    >
      <div className="space-y-6" data-new-molecules="">
        <span className="sr-only">NEW.MOLECULES</span>

        {controlsNote ? (
          <div data-controls-note="">
            <Banner kind="info" live="status" title={controlsNote.unchecked ? copy('plan.molecules.controls.unchecked', { names: controlsNote.names.join(', ') }) : copy('plan.molecules.controls.dropped', { names: controlsNote.names.join(', ') })} onDismiss={() => setControlsNote(null)} dismissLabel={copy('plan.molecules.controls.dismiss')} />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2 border border-line px-4 py-3">
          <p className="text-sm text-ink-2">{copy('ui.protonation.hint')}</p>
          <RouterLink to="/protonation" search={{library:activeLibraryId ?? undefined,draft:draft?.id}} className="text-sm font-semibold underline">{copy('ui.protonation.open')}</RouterLink>
        </div>
        {/* Combinable Intake Sources */}
        <section className="space-y-4 panel p-5" {...planField('molecules', 'library_id')}>
          <ChoiceCardGroup
            legend={copy('plan.molecules.source_legend')}
            value={source}
            onChange={(v) => {
              userPickedSource.current = true;
              const next = v as MoleculeSourceKind;
              setSource(next);
              if (next === 'example' && exampleLib) {
                selectLibrary(exampleLib.id, exampleLib);
              }
            }}
            options={sourceOptions}
            recommendedLabel={copy('plan.decision.recommended')}
          />

          {source === 'saved' ? (
            <div className="space-y-2 border-t border-line pt-4">
              {libraries.isLoading ? (
                <Skeleton lines={3} label={copy('ui.state.loading')} />
              ) : libraries.error ? (
                <ErrorPanel
                  error={asAppError(libraries.error)}
                  actions={
                    <Button size="sm" onClick={() => void libraries.refetch()}>
                      {copy('ui.action.try_again')}
                    </Button>
                  }
                />
              ) : (libraries.data ?? []).length === 0 ? (
                <p className="text-sm text-ink-2">{copy('plan.molecules.no_saved')}</p>
              ) : (
                <ul className="space-y-2">
                  {(libraries.data ?? []).map((lib) => {
                    const active = activeLibraryId === lib.id;
                    return (
                      <li key={lib.id}>
                        <button
                          type="button"
                          onClick={() => selectLibrary(lib.id, lib)}
                          aria-pressed={active}
                          data-library-choice={lib.id}
                          className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2 border px-4 py-3 text-left ${active ? 'border-ink bg-surface-2' : 'border-line-2 bg-surface-1 hover:bg-hover'}`}
                        >
                          <div className="flex items-center gap-2">
                            <span className="font-[600] text-ink">{lib.name}</span>
                            {lib.molecule_class ? <Tag>{lib.molecule_class}</Tag> : null}
                          </div>
                          <span className="num text-xs text-ink-2">{formatCount(lib.total)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : null}

          {source === 'upload' ? (
            <div className="space-y-3 border-t border-line pt-4">
              <FileDrop
                label={copy('plan.molecules.upload_button')}
                accept=".smi,.smiles,.sdf,.mol2,.pdb,.pdbqt,.fasta,.fa,.csv,.tsv,.zip,.tar,.gz"
                formats={copy('plan.molecules.upload_formats')}
                multiple
                chosen={uploadFiles}
                disabledReason={uploadMutation.isPending ? copy('plan.molecules.uploading') : undefined}
                onFiles={(files) => {
                  if (files.length === 0) return;
                  setUploadFiles(files);
                  uploadMutation.mutate({ files });
                }}
              />
              <p className="text-xs text-ink-3">{copy('plan.molecules.append_note')}</p>
            </div>
          ) : null}

          {source === 'paste' ? (
            <div className="space-y-3 border-t border-line pt-4" data-smiles-paste="">
              <div className="space-y-2 rounded-2 border border-line bg-surface-2 p-3" data-compound-lookup="">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[14rem] flex-1">
                    <TextField
                      label={copy('plan.molecules.lookup_label')}
                      help={copy('plan.molecules.lookup_help')}
                      placeholder={copy('plan.molecules.lookup_placeholder')}
                      value={lookupQuery}
                      disabled={Boolean(lookupBlocked)}
                      onChange={(e) => {
                        setLookupQuery(e.target.value);
                        if (lookupMutation.error) lookupMutation.reset();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !lookupBlocked && lookupQuery.trim() && !lookupMutation.isPending) {
                          e.preventDefault();
                          lookupMutation.mutate(lookupQuery.trim());
                        }
                      }}
                    />
                  </div>
                  <Button
                    loading={lookupMutation.isPending}
                    disabledReason={
                      lookupBlocked ??
                      (lookupMutation.isPending
                        ? copy('plan.molecules.lookup_pending')
                        : !lookupQuery.trim()
                          ? copy('plan.molecules.lookup_empty')
                          : undefined)
                    }
                    onClick={() => lookupMutation.mutate(lookupQuery.trim())}
                  >
                    {copy('plan.molecules.lookup_button')}
                  </Button>
                </div>
                {lookupErr ? (
                  <div data-lookup-error="">
                    <Banner kind="failure" title={lookupErr.title} live="status">
                      {lookupErr.cause_text ? <p>{lookupErr.cause_text}</p> : null}
                      {lookupErr.effect ? <p>{lookupErr.effect}</p> : null}
                    </Banner>
                  </div>
                ) : null}
                {lookupResult ? (
                  <p className="text-xs text-ink-2" role="status" data-lookup-result="">
                    {copy('plan.molecules.lookup_added', {
                      name: lookupResult.name,
                      cid: String(lookupResult.cid),
                      smiles: lookupResult.smiles,
                    })}
                  </p>
                ) : null}
              </div>
              <TextField
                label={copy('plan.molecules.paste_name')}
                value={pasteName}
                onChange={(e) => setPasteName(e.target.value)}
              />
              <SmilesInput
                value={smilesText}
                onChange={setSmilesText}
                problems={inlineSmilesProblems}
              />
              <Button
                variant="primary"
                loading={uploadMutation.isPending}
                disabledReason={
                  uploadMutation.isPending
                    ? copy('plan.molecules.uploading')
                    : !smilesText.trim()
                      ? copy('plan.molecules.paste_empty')
                      : undefined
                }
                onClick={() => {
                  const file = new File([smilesText], 'pasted.smi', { type: 'text/plain' });
                  uploadMutation.mutate({ files: [file], name: pasteName.trim() || undefined });
                }}
              >
                {copy('plan.molecules.paste_submit')}
              </Button>
            </div>
          ) : null}

          {source === 'kmers' ? (
            <div className="space-y-4 border-t border-line pt-4" data-kmers-builder="">
              <TextArea
                label={copy('plan.molecules.kmers.fasta')}
                help={copy('plan.molecules.kmers.fasta_help')}
                value={fastaText}
                onChange={(e) => {
                  setFastaText(e.target.value);
                  setKmerPreview(null);
                }}
                mono
                rows={5}
              />
              <div className="grid gap-3 sm:grid-cols-3">
                <NumberField
                  label={copy('plan.molecules.kmers.min')}
                  value={minLen}
                  min={2}
                  max={50}
                  onChange={(v) => {
                    setMinLen(v);
                    setKmerPreview(null);
                  }}
                />
                <NumberField
                  label={copy('plan.molecules.kmers.max')}
                  value={maxLen}
                  min={2}
                  max={50}
                  onChange={(v) => {
                    setMaxLen(v);
                    setKmerPreview(null);
                  }}
                />
                <NumberField
                  label={copy('plan.molecules.kmers.step')}
                  value={kmerStep}
                  min={1}
                  max={20}
                  onChange={(v) => {
                    setKmerStep(v);
                    setKmerPreview(null);
                  }}
                />
              </div>
              <Checkbox
                label={copy('plan.molecules.kmers.dedupe')}
                checked={dedupeKmers}
                onChange={(on) => {
                  setDedupeKmers(on);
                  setKmerPreview(null);
                }}
              />
              <div className="flex flex-wrap items-center gap-2 rounded-2 border border-line bg-inset p-3 text-xs text-ink-2">
                <EvidenceChip evidence="estimate" showAll />
                <span>{copy('plan.molecules.kmers.foresight')}</span>
              </div>
              {minLen !== null && maxLen !== null && minLen > maxLen ? (
                <p className="text-xs text-danger" role="status">
                  {copy('plan.molecules.kmers.min_gt_max')}
                </p>
              ) : null}
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  loading={kmerPreviewMutation.isPending}
                  disabledReason={
                    kmerPreviewMutation.isPending
                      ? copy('plan.molecules.kmers.previewing')
                      : !fastaText.trim()
                        ? copy('plan.molecules.kmers.fasta_help')
                        : minLen !== null && maxLen !== null && minLen > maxLen
                          ? copy('plan.molecules.kmers.min_gt_max')
                          : undefined
                  }
                  onClick={() => kmerPreviewMutation.mutate()}
                >
                  {copy('plan.molecules.kmers.preview')}
                </Button>
                <Button
                  variant="primary"
                  loading={kmerBuildMutation.isPending}
                  disabledReason={
                    kmerBuildMutation.isPending
                      ? copy('plan.molecules.kmers.building')
                      : !fastaText.trim()
                        ? copy('plan.molecules.kmers.fasta_help')
                        : minLen !== null && maxLen !== null && minLen > maxLen
                          ? copy('plan.molecules.kmers.min_gt_max')
                          : undefined
                  }
                  onClick={() => kmerBuildMutation.mutate()}
                >
                  {copy('plan.molecules.kmers.build')}
                </Button>
              </div>
              {kmerPreview ? (
                <p className="num text-sm text-ink" data-kmer-preview="">
                  {copy('plan.molecules.kmers.preview_line', {
                    generated: formatCount(kmerPreview.total_generated),
                    unique: formatCount(kmerPreview.unique),
                    dupes: formatCount(kmerPreview.duplicates_removed),
                  })}
                </p>
              ) : null}
            </div>
          ) : null}

          {source === 'picker' && uploadRoots.length > 0 ? (
            <div className="space-y-3 border-t border-line pt-4">
              <Select
                label={copy('plan.molecules.source.picker')}
                value={effectiveRoot}
                onChange={setPickerRoot}
                options={uploadRoots.map((r) => ({ value: r.id, label: r.label }))}
              />
              {browseQuery.data?.entries?.length ? (
                <ul className="space-y-1">
                  {browseQuery.data.entries
                    .filter((e) => e.kind === 'file')
                    .map((entry) => (
                      <li key={entry.name}>
                        <Button
                          size="sm"
                          loading={pickMutation.isPending}
                          disabledReason={pickMutation.isPending ? copy('ui.state.loading') : undefined}
                          onClick={() => pickMutation.mutate(entry.name)}
                        >
                          {entry.name}
                        </Button>
                      </li>
                    ))}
                </ul>
              ) : null}
            </div>
          ) : null}

          {appErr ? (
            <Banner kind="failure" title={appErr.title}>
              {appErr.cause_text ? <p>{appErr.cause_text}</p> : null}
              {appErr.effect ? <p>{appErr.effect}</p> : null}
            </Banner>
          ) : null}
        </section>

        {/* CSV Column Mapping card when needed */}
        {summary && summary.needsMapping.length > 0 ? (
          <section className="space-y-4 panel p-5" data-csv-mapping="">
            <h2 className="text-base font-[600] text-ink">{copy('plan.molecules.mapping.title')}</h2>
            {summary.needsMapping.map((m) => {
              const current = mappingChoices[m.file] ?? { smiles: m.suggestedSmiles, name: m.suggestedName };
              return (
                <div key={m.file} className="space-y-3 border-t border-line pt-3">
                  <p className="mono text-xs text-ink-2">{copy('plan.molecules.mapping.file', { file: m.file })}</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Select
                      label={copy('plan.molecules.mapping.smiles')}
                      value={current.smiles}
                      options={m.columns.map((c) => ({ value: c, label: c }))}
                      onChange={(val) => setMappingChoices((prev) => ({ ...prev, [m.file]: { ...current, smiles: val } }))}
                    />
                    <Select
                      label={copy('plan.molecules.mapping.name')}
                      value={current.name}
                      options={[{ value: '', label: copy('plan.molecules.mapping.none') }, ...m.columns.map((c) => ({ value: c, label: c }))]}
                      onChange={(val) => setMappingChoices((prev) => ({ ...prev, [m.file]: { ...current, name: val } }))}
                    />
                  </div>
                </div>
              );
            })}
            <Button
              variant="primary"
              loading={mappingMutation.isPending}
              disabledReason={mappingMutation.isPending ? copy('plan.molecules.mapping.applying') : undefined}
              onClick={() => mappingMutation.mutate()}
            >
              {copy('plan.molecules.mapping.apply')}
            </Button>
          </section>
        ) : null}

        {/* AC-NEW.MOLECULES-05: Supplied PDBQT intake notice */}
        {summary && summary.suppliedPdbqtCount > 0 ? (
          <Banner kind="decision" title={copy('plan.molecules.pdbqt_banner_title')} data-supplied-pdbqt="">
            {copy('plan.molecules.pdbqt_banner_body', {
              count: formatCount(summary.suppliedPdbqtCount),
              rigid: formatCount(summary.suppliedZeroFreeBonds),
            })}
          </Banner>
        ) : null}

        {/* Name collision blocker notice */}
        {summary && summary.collisions.length > 0 ? (
          <Banner kind="blocker" title={copy('plan.molecules.collisions_title')}>
            {copy('plan.molecules.collisions_body', {
              count: formatCount(summary.collisions.length),
              example: summary.collisions[0]?.names.join(' / ') ?? summary.collisions[0]?.safe ?? '',
            })}
          </Banner>
        ) : null}

        {/* Open Decisions for molecules */}
        {moleculeDecisions.length > 0 ? (
          <section className="space-y-3 panel p-5">
            <DecisionInbox
              decisions={moleculeDecisions}
              onAnswer={(d, opt) => answer(d, opt)}
              engineName={engineName}
              policiesHref="/settings/policies"
            />
          </section>
        ) : null}

        {/* Intake Funnel & Line-numbered Problems (AC-NEW.MOLECULES-01, AC-NEW.MOLECULES-02) */}
        {summary ? (
          <section className="space-y-4 panel p-5" data-intake-funnel="">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-[600] text-ink">
                {copy('plan.molecules.funnel.title')} · <span className="font-[500] text-ink-2">{summary.name}</span>
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {summary.problems > 0 ? (
                  <>
                    <Button size="sm" onClick={() => setShowProblems((s) => !s)}>
                      {showProblems ? copy('plan.molecules.funnel.hide_problems') : copy('plan.molecules.funnel.show_problems')}
                    </Button>
                    <UiLink
                      href={`/api/libraries/${encodeURIComponent(summary.id)}/problems?format=csv`}
                      download
                      className="text-xs"
                    >
                      {copy('plan.molecules.funnel.download_problems')}
                    </UiLink>
                  </>
                ) : null}
              </div>
            </div>

            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-2 border border-line bg-surface-2 px-3 py-2">
                <dt className="text-xs text-ink-3">{copy('plan.molecules.funnel.read')}</dt>
                <dd className="num text-lg font-[600] text-ink">{formatCount(summary.read)}</dd>
              </div>
              <div className="rounded-2 border border-line bg-surface-2 px-3 py-2">
                <dt className="text-xs text-ink-3">{copy('plan.molecules.funnel.valid')}</dt>
                <dd className="num text-lg font-[600] text-ink">{formatCount(summary.valid)}</dd>
              </div>
              <div className="rounded-2 border border-line bg-surface-2 px-3 py-2">
                <dt className="text-xs text-ink-3">{copy('plan.molecules.funnel.unique')}</dt>
                <dd className="num text-lg font-[600] text-ink">{formatCount(summary.unique)}</dd>
              </div>
              <div className="rounded-2 border border-line bg-surface-2 px-3 py-2">
                <dt className="text-xs text-ink-3">{copy('plan.molecules.funnel.selected')}</dt>
                <dd className="num text-lg font-[600] text-ink">{formatCount(selectedCount)}</dd>
              </div>
            </dl>

            {summary.problems > 0 || summary.duplicates > 0 ? (
              <p className="text-xs text-ink-2">
                {summary.problems > 0 ? copy('plan.molecules.funnel.problems', { count: summary.problems }) : ''}
                {summary.problems > 0 && summary.duplicates > 0 ? ' · ' : ''}
                {summary.duplicates > 0 ? copy('plan.molecules.funnel.duplicates', { count: summary.duplicates }) : ''}
              </p>
            ) : null}

            {/* Salts and mixtures: a visible choice per entry (in the table) and for every undecided one at once (F043) */}
            {summary.salts > 0 ? (
              <div className="space-y-2 border-t border-line pt-3" data-salts-panel="">
                <p className="text-sm text-ink">{copy('plan.molecules.salts.body', { count: summary.salts })}</p>
                {saltAllMutation.isPending ? (
                  <p role="status" className="num text-sm text-ink-2">
                    {copy('plan.molecules.salts.working', { done: formatCount(saltProgress?.done ?? 0), total: formatCount(saltProgress?.total ?? 0) })}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => saltAllMutation.mutate('largest')}>
                      {copy('plan.molecules.salts.all_largest')}
                    </Button>
                    <Button size="sm" onClick={() => saltAllMutation.mutate('reject')}>
                      {copy('plan.molecules.salts.all_reject')}
                    </Button>
                    {saltAllMutation.isSuccess ? (
                      <span role="status" className="text-sm text-ink-2">
                        {saltAllMutation.data > 0 ? copy('plan.molecules.salts.done', { count: saltAllMutation.data }) : copy('plan.molecules.salts.none_left')}
                      </span>
                    ) : null}
                  </div>
                )}
              </div>
            ) : null}

            {showProblems ? (
              <div className="space-y-2 border-t border-line pt-3" data-problems-panel="">
                {problemRows.length === 0 ? (
                  <p className="text-sm text-ink-2">{copy('plan.molecules.problems.empty')}</p>
                ) : (
                  <ul className="max-h-56 space-y-1 overflow-auto text-xs text-ink-2">
                    {problemRows.map((p, idx) => (
                      <li key={`${p.file}-${p.line ?? idx}`} className="mono rounded-1 bg-inset px-2.5 py-1.5">
                        {p.line != null
                          ? copy('plan.molecules.problems.line', { line: formatCount(p.line), reason: p.reason, text: p.text })
                          : copy('plan.molecules.problems.noline', { file: p.file, reason: p.reason, text: p.text })}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Subset, Optional Filters & Starting 3D Shape (AC-NEW.MOLECULES-03, AC-NEW.MOLECULES-04) */}
        {summary ? (
          <section className="space-y-5 panel p-5" {...planField('molecules', 'selection')}>
            <h2 className="text-base font-[600] text-ink">{copy('plan.molecules.selection.title')}</h2>

            {/* Subset mode: all vs random with recorded seed */}
            <div className="space-y-3">
              <ChoiceCardGroup
                legend={copy('plan.molecules.selection.use')}
                value={currentSelection?.kind === 'query' ? null : subsetMode}
                onChange={(v) => {
                  const next = v as 'all' | 'random';
                  setSubsetMode(next);
                  if (next === 'all') {
                    selectionMutation.mutate({ kind: 'all' });
                  }
                }}
                options={[
                  {
                    value: 'all',
                    title: copy('plan.molecules.selection.all'),
                    consequence: `${formatCount(summary.unique)}`,
                  },
                  {
                    value: 'random',
                    title: copy('plan.molecules.selection.random'),
                    consequence: copy('ui.seed.help'),
                  },
                ]}
              />

              {/* A filter is neither of the two: say what is on. And while the set is being made to agree with this draft, say so. */}
              {currentSelection?.kind === 'query' && currentSelection.filter ? (
                <p className="num text-sm text-ink" data-filter-on="">
                  {copy('plan.molecules.selection.filtered', { filter: currentSelection.filter, count: formatCount(summary.selected) })}
                </p>
              ) : null}
              {!synced ? (
                <p role="status" className="num text-sm text-ink-2" data-selection-syncing="">
                  {copy('plan.molecules.selection.syncing', { count: formatCount(summary.selected) })}
                </p>
              ) : null}

              {subsetMode === 'random' ? (
                <div className="space-y-3 rounded-2 border border-line bg-surface-2 p-4" data-random-subset="">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <NumberField
                      label={copy('plan.molecules.selection.n')}
                      value={sampleN}
                      min={1}
                      max={Math.max(1, summary.unique)}
                      onChange={setSampleN}
                    />
                    <SeedInput
                      value={sampleSeed}
                      typed={sampleSeedTyped}
                      onChange={(val, by) => {
                        setSampleSeed(val);
                        setSampleSeedTyped(by === 'typed');
                      }}
                    />
                  </div>
                  <Button
                    variant="primary"
                    loading={selectionMutation.isPending}
                    disabledReason={
                      selectionMutation.isPending
                        ? copy('plan.molecules.selection.applying')
                        : sampleN === null || sampleN < 1
                          ? copy('plan.molecules.selection.n')
                          : undefined
                    }
                    onClick={() => {
                      if (sampleN !== null) {
                        selectionMutation.mutate({ kind: 'random', n: sampleN, seed: sampleSeed });
                      }
                    }}
                  >
                    {copy('plan.molecules.selection.apply_random')}
                  </Button>
                  {currentSelection?.kind === 'random' && currentSelection.n != null && currentSelection.seed != null ? (
                    <p className="num text-sm text-ink" data-random-recorded="">
                      {copy('plan.molecules.selection.recorded', {
                        n: formatCount(currentSelection.n),
                        seed: String(currentSelection.seed),
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {/* Optional filters: off by default, preview required before enabling (AC-NEW.MOLECULES-04) */}
            <div className="space-y-3 border-t border-line pt-4" data-optional-filters="">
              <h3 className="text-sm font-[600] text-ink">{copy('plan.molecules.filters.heading')}</h3>
              <p className="text-xs text-ink-2">{copy('plan.molecules.filters.help')}</p>
              {/* The presets only check; while checking is blocked they would be buttons that cannot work, so they wait too */}
              {block === null ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-[500] text-ink-3">{copy('plan.molecules.filters.presets_label')}:</span>
                  {[
                    { label: copy('plan.molecules.filters.preset_druglike'), expr: 'mw<=500;rotatable_bonds<=10;hbd<=5;hba<=10' },
                    { label: copy('plan.molecules.filters.preset_fragment'), expr: 'mw<=300;heavy_atoms<=22;rotatable_bonds<=3' },
                    { label: copy('plan.molecules.filters.preset_leadlike'), expr: 'mw 250..350;logp<=3.5;rotatable_bonds<=7' },
                  ].map((preset) => (
                    <Button
                      key={preset.expr}
                      size="sm"
                      disabledReason={filterPreviewMutation.isPending ? copy('plan.molecules.filters.previewing') : undefined}
                      onClick={() => {
                        setFilterExpr(preset.expr);
                        filterPreviewMutation.mutate(preset.expr);
                      }}
                    >
                      {preset.label}
                    </Button>
                  ))}
                </div>
              ) : null}
              <TextField
                label={copy('plan.molecules.filters.expr')}
                value={filterExpr}
                mono
                onChange={(e) => setFilterExpr(e.target.value)}
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  loading={filterPreviewMutation.isPending}
                  disabledReason={
                    blockedText ??
                    (filterPreviewMutation.isPending
                      ? copy('plan.molecules.filters.previewing')
                      : !trimmedFilter
                        ? copy('plan.molecules.filters.expr')
                        : undefined)
                  }
                  onClick={() => filterPreviewMutation.mutate(trimmedFilter)}
                >
                  {copy('plan.molecules.filters.preview')}
                </Button>
                <Button
                  variant="primary"
                  loading={selectionMutation.isPending}
                  disabledReason={
                    blockedText ??
                    (selectionMutation.isPending
                      ? copy('plan.molecules.selection.applying')
                      : !previewMatchesCurrent
                        ? copy('plan.molecules.filters.help')
                        : filterPreview && filterPreview.would_keep === 0
                          ? copy('plan.molecules.filters.keeps_none')
                          : undefined)
                  }
                  onClick={() => {
                    if (previewMatchesCurrent) {
                      selectionMutation.mutate({ kind: 'query', filter: trimmedFilter });
                    }
                  }}
                >
                  {copy('plan.molecules.filters.apply', {
                    remove: formatCount(previewMatchesCurrent && filterPreview ? filterPreview.would_remove : 0),
                  })}
                </Button>
                {currentSelection?.kind === 'query' && currentSelection.filter ? (
                  <Button size="sm" onClick={() => selectionMutation.mutate({ kind: 'all' })}>
                    {copy('plan.molecules.filters.clear')}
                  </Button>
                ) : null}
              </div>
              {previewMatchesCurrent && filterPreview ? (
                <p className="num text-sm font-[500] text-ink" data-filter-preview="">
                  {copy('plan.molecules.filters.would_remove', {
                    remove: formatCount(filterPreview.would_remove),
                    keep: formatCount(filterPreview.would_keep),
                  })}
                </p>
              ) : null}
              {currentSelection?.kind === 'random' ? <p className="text-xs text-ink-2">{copy('plan.molecules.filters.replaces_sample')}</p> : null}
            </div>

            {/* Starting 3D shape */}
            <div className="space-y-3 border-t border-line pt-4" {...planField('molecules', 'shape')}>
              <ChoiceCardGroup
                legend={copy('plan.molecules.shape.heading')}
                value={shapeChoice}
                onChange={(v) => setShape(v as 'keep_file_3d' | 'rebuild_all')}
                options={[
                  {
                    value: 'keep_file_3d',
                    title: copy('plan.molecules.shape.keep'),
                    consequence: copy('plan.molecules.shape.keep_consequence'),
                  },
                  {
                    value: 'rebuild_all',
                    title: copy('plan.molecules.shape.rebuild'),
                    consequence: copy('plan.molecules.shape.rebuild_consequence'),
                  },
                ]}
              />
              <SettingMeta
                {...(shapeDefault
                  ? { defaultText: shapeTitle(String(shapeDefault.value)), defaultWhy: shapeDefault.reason ?? undefined, defaultBasis: shapeDefault.basis ?? undefined }
                  : { unavailableReason: defaults.whyNot('draft', 'molecules.shape') ?? undefined })}
                changed={shapeDefault !== undefined && shapeChoice !== shapeDefault.value}
                valueKey={shapeChoice}
                onReset={shapeDefault ? () => setShape(shapeDefault.value as 'keep_file_3d' | 'rebuild_all', true) : undefined}
                resetLabel={copy('ui.setting.reset_named', { label: copy('plan.molecules.shape.heading') })}
                resetTo={shapeDefault ? copy('ui.setting.reset_to', { value: shapeTitle(String(shapeDefault.value)) }) : undefined}
                compareLabel={copy('plan.molecules.shape.heading')}
                compare={
                  shapeDefault ? (
                    <WhatIfCompare
                      label={copy('plan.molecules.shape.heading')}
                      yoursText={shapeTitle(shapeChoice)}
                      defaultText={shapeTitle(String(shapeDefault.value))}
                      toDefault={{ molecules: { shape: shapeDefault.value } }}
                      onUseDefault={() => setShape(shapeDefault.value as 'keep_file_3d' | 'rebuild_all', true)}
                    />
                  ) : undefined
                }
              />
              <SeedInput
                value={shapeSeed}
                typed={shapeSeedTyped}
                onChange={(val, by) => {
                  setShapeSeedTyped(by === 'typed');
                  patch(
                    {
                      molecules: {
                        library_id: activeLibraryId,
                        selection: draft?.molecules?.selection ?? null,
                        controls: draft?.molecules?.controls ?? [],
                        shape: shapeChoice,
                        shape_seed: val,
                      },
                    },
                    settingMeta({ step: 'molecules', id: 'molecules:shape_seed', label: copy('ui.seed.label'), from: String(shapeSeed), to: String(val) }),
                  );
                }}
              />
            </div>
          </section>
        ) : null}

        {/* Virtualised Molecule Table (AC-NEW.MOLECULES-06) */}
        {summary ? (
          <MoleculeTable
            rows={combinedRows}
            totalRows={firstPage.totalRows || summary.unique}
            search={searchText}
            onSearchChange={setSearchText}
            hasMore={Boolean(nextCursor)}
            loadingMore={loadMoreMutation.isPending}
            onLoadMore={() => {
              if (nextCursor) loadMoreMutation.mutate(nextCursor);
            }}
            onRoleChange={(name, role) => roleMutation.mutate({ name, role })}
            onSaltChoice={(name, choice) => saltMutation.mutate({ name, choice })}
            saltBusy={saltMutation.isPending ? (saltMutation.variables?.name ?? null) : null}
          />
        ) : null}
      </div>
    </StepFrame>
  );
}
