// The Policies editor of Settings (UX_SPEC 2.8): list, create, edit and delete named Policies. Nothing here pre-answers a
// Decision by itself: a Policy exists only because the person saved it, appears in the Sentence when it answers, and can
// be deleted without changing a finished screen's Record. There is no default policy.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, asAppError, keys, policiesQuery, unwrap, type Policy as PolicyDoc } from '../api';
import { copy } from '../messages';
import { Banner, Button, Dialog, EmptyState, ErrorPanel, Select, Skeleton, TextField, useToast } from '../ui';
import { POLICY_ANSWERS, POLICY_CLASSES, Policy, policyAnswerLabel, policyClassLabel, type PolicyClass } from './Policy';

interface Form {
  /** The id of the policy being edited, or null for a new one. */
  id: string | null;
  name: string;
  klass: PolicyClass | '';
  answer: string;
  description: string;
}

const emptyForm = (): Form => ({ id: null, name: '', klass: '', answer: '', description: '' });

export function PoliciesEditor() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { data, isPending, error, refetch } = useQuery(policiesQuery());
  const [form, setForm] = useState<Form | null>(null);
  const [removing, setRemoving] = useState<PolicyDoc | null>(null);
  const policies = data?.policies ?? [];

  const save = useMutation({
    mutationFn: async (f: Form) => {
      const body = { name: f.name.trim(), class: f.klass as PolicyClass, answer: f.answer, ...(f.description.trim() ? { description: f.description.trim() } : {}) };
      return f.id
        ? unwrap(await api.PUT('/api/settings/policies/{id}', { params: { path: { id: f.id } }, body }))
        : unwrap(await api.POST('/api/settings/policies', { body }));
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.policies() });
      setForm(null);
      toast(copy('plan.policy.toast_saved'));
    },
  });

  const remove = useMutation({
    mutationFn: async (policy: PolicyDoc) => unwrap(await api.DELETE('/api/settings/policies/{id}', { params: { path: { id: policy.id } } })),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.policies() });
      setRemoving(null);
      toast(copy('plan.policy.toast_deleted'));
    },
  });

  const complete = form !== null && form.name.trim() !== '' && form.klass !== '' && form.answer !== '';
  const answers = form && form.klass ? POLICY_ANSWERS[form.klass] : [];

  return (
    <div className="space-y-5" data-policies-editor="">
      <p className="text-sm text-ink-2">{copy('plan.policy.never')}</p>

      {isPending ? (
        <Skeleton lines={3} label={copy('ui.state.loading')} />
      ) : error ? (
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : policies.length === 0 && !form ? (
        <EmptyState sentence={copy('ui.settings.policies.none')} action={<Button variant="primary" onClick={() => setForm(emptyForm())}>{copy('plan.policy.new')}</Button>} />
      ) : (
        <ul className="space-y-3">
          {policies.map((policy) => (
            <Policy
              key={policy.id}
              policy={policy}
              onEdit={(p) => setForm({ id: p.id, name: p.name, klass: p.class, answer: p.answer, description: p.description ?? '' })}
              onDelete={setRemoving}
            />
          ))}
        </ul>
      )}

      {form ? (
        <form
          className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5"
          aria-label={form.id ? copy('plan.policy.edit_title') : copy('plan.policy.new_title')}
          onSubmit={(event) => {
            event.preventDefault();
            if (complete) save.mutate(form);
          }}
        >
          <h3 className="text-md font-[600] text-ink">{form.id ? copy('plan.policy.edit_title') : copy('plan.policy.new_title')}</h3>
          <TextField label={copy('ui.settings.policies.name')} help={copy('plan.policy.name_help')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          {form.id ? (
            <p className="text-sm text-ink-2">
              <span className="text-ink-3">{copy('ui.settings.policies.class')}: </span>
              {form.klass ? policyClassLabel(form.klass) : null}
            </p>
          ) : (
            <Select
              label={copy('ui.settings.policies.class')}
              value={form.klass}
              placeholder={copy('plan.policy.class_placeholder')}
              options={POLICY_CLASSES.map((c) => ({ value: c, label: policyClassLabel(c) }))}
              onChange={(value) => {
                const klass = value as PolicyClass;
                setForm({ ...form, klass, answer: POLICY_ANSWERS[klass].length === 1 ? (POLICY_ANSWERS[klass][0] ?? '') : '' });
              }}
            />
          )}
          {form.klass ? (
            <Select
              label={copy('ui.settings.policies.answer')}
              value={form.answer}
              placeholder={copy('plan.policy.answer_placeholder')}
              options={answers.map((a) => ({ value: a, label: policyAnswerLabel(form.klass, a) }))}
              onChange={(value) => setForm({ ...form, answer: value })}
            />
          ) : (
            <p className="text-sm text-ink-2">{copy('plan.policy.answer_needs_class')}</p>
          )}
          <TextField label={copy('plan.policy.note_label')} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          {save.error ? <Banner kind="failure" live="alert" title={asAppError(save.error).title}>{asAppError(save.error).cause_text}</Banner> : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" loading={save.isPending} disabledReason={save.isPending ? copy('plan.policy.saving') : complete ? undefined : copy('plan.policy.incomplete')}>
              {complete ? copy('plan.policy.save_named', { name: form.name.trim() }) : copy('plan.policy.save')}
            </Button>
            <Button onClick={() => setForm(null)}>{copy('ui.action.cancel')}</Button>
          </div>
        </form>
      ) : policies.length > 0 ? (
        <Button onClick={() => setForm(emptyForm())}>{copy('plan.policy.new')}</Button>
      ) : null}

      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={removing ? copy('plan.policy.delete_confirm', { name: removing.name }) : ''}
        description={copy('ui.settings.policies.delete_note')}
        actions={
          <>
            <Button onClick={() => setRemoving(null)}>{copy('ui.action.cancel')}</Button>
            <Button variant="danger" loading={remove.isPending} disabledReason={remove.isPending ? copy('plan.policy.deleting') : undefined} onClick={() => removing && remove.mutate(removing)}>
              {removing ? copy('plan.policy.delete_confirm', { name: removing.name }) : copy('plan.policy.delete')}
            </Button>
          </>
        }
      >
        {remove.error ? <Banner kind="failure" live="alert" title={asAppError(remove.error).title} /> : null}
      </Dialog>
    </div>
  );
}
