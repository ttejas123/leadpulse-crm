/**
 * Settings for custom fields, email templates, automation rules and the website lead form.
 */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CUSTOM_FIELD_TYPES,
  describeAction,
  describeTrigger,
  LEAD_STATUSES,
  renderTemplate,
  TEMPLATE_VARIABLES,
  type CustomEntity,
  type CustomFieldType,
  type RuleAction,
  type RuleInput,
  type RuleTrigger,
} from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { LEAD_SOURCES, relativeTime } from '@/lib/format';
import type { AutomationRule, CustomFieldDef, EmailTemplate } from '@/lib/types';
import { useDirtyGuard } from '@/app/guards';
import { useAuthed, useMembers } from '@/app/session';
import { Badge, Button, ConfirmDialog, Dialog, EmptyState, ErrorState, Input, Select, TableSkeleton, Textarea, useToast } from '@/components/ui';
import { Icon } from '@/components/Icon';
import { SettingsFrame } from './SettingsPages';

const firstError = (e: unknown) => (e instanceof ApiError && e.fields ? Object.values(e.fields)[0] : errorMessage(e));
const fieldErrors = (e: unknown) => (e instanceof ApiError && e.fields ? e.fields : {});

/* ================================================================= Custom fields */

const TYPE_LABEL: Record<CustomFieldType, string> = { text: 'Text', number: 'Number', date: 'Date', select: 'Dropdown', checkbox: 'Tick box' };

export function CustomFieldsSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['custom-fields'], queryFn: () => api.listCustomFields() });
  const [editing, setEditing] = useState<CustomFieldDef | { entity: CustomEntity } | null>(null);
  const [removing, setRemoving] = useState<CustomFieldDef | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['custom-fields'] });
  const move = useMutation({ mutationFn: (v: { id: string; dir: -1 | 1 }) => api.moveCustomField(v.id, v.dir), onSuccess: refresh, onError: (e) => toast(errorMessage(e), 'error') });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteCustomField(id),
    onSuccess: () => {
      toast('Field deleted');
      setRemoving(null);
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  return (
    <SettingsFrame title="Custom fields" subtitle="Add your own fields to leads and deals, such as Industry, Budget or Renewal date.">
      {q.isLoading ? (
        <TableSkeleton rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          {(['lead', 'deal'] as const).map((entity) => {
            const list = (q.data ?? []).filter((f) => f.entity === entity).sort((a, b) => a.position - b.position);
            return (
              <section key={entity} className="card" aria-labelledby={`cf-h-${entity}`}>
                <div className="row between" style={{ marginBottom: 16 }}>
                  <h2 id={`cf-h-${entity}`} className="card-title">
                    {entity === 'lead' ? 'Lead fields' : 'Deal fields'}
                  </h2>
                  <Button size="sm" icon="plus" onClick={() => setEditing({ entity })}>
                    Add field
                  </Button>
                </div>
                {!list.length ? (
                  <p className="small muted" style={{ margin: 0 }}>
                    No {entity} fields yet.
                  </p>
                ) : (
                  <ol className="stack-sm" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                    {list.map((f, i) => (
                      <li key={f.id} className="row" style={{ padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 10 }}>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="small" style={{ fontWeight: 600 }}>
                            {f.label}
                          </div>
                          <div className="xs muted" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {TYPE_LABEL[f.type]}
                            {f.type === 'select' && ` · ${f.options.join(', ')}`}
                          </div>
                        </div>
                        <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Move ${f.label} up`} disabled={i === 0} onClick={() => move.mutate({ id: f.id, dir: -1 })}>
                          ↑
                        </Button>
                        <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Move ${f.label} down`} disabled={i === list.length - 1} onClick={() => move.mutate({ id: f.id, dir: 1 })}>
                          ↓
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(f)}>
                          Edit
                        </Button>
                        <Button size="sm" variant="ghost" className="btn-icon" aria-label={`Delete ${f.label}`} onClick={() => setRemoving(f)}>
                          <Icon name="close" size={14} />
                        </Button>
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            );
          })}
        </div>
      )}
      {editing && <FieldDialog initial={editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      <ConfirmDialog
        open={!!removing}
        title={`Delete “${removing?.label}”?`}
        body="The field disappears from every record. Values already entered are hidden, not shown anywhere else."
        confirmLabel="Delete field"
        tone="danger"
        loading={del.isPending}
        onConfirm={() => removing && del.mutate(removing.id)}
        onClose={() => setRemoving(null)}
      />
    </SettingsFrame>
  );
}

function FieldDialog({ initial, onClose, onSaved }: { initial: CustomFieldDef | { entity: CustomEntity }; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const existing = 'id' in initial ? initial : null;
  const [label, setLabel] = useState(existing?.label ?? '');
  const [type, setType] = useState<CustomFieldType>(existing?.type ?? 'text');
  const [options, setOptions] = useState((existing?.options ?? []).join('\n'));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const opts = options.split('\n').map((o) => o.trim()).filter(Boolean);
  const save = useMutation({
    mutationFn: () => (existing ? api.updateCustomField(existing.id, { label, options: opts }) : api.createCustomField({ entity: initial.entity, label, type, options: opts })),
    onSuccess: () => {
      toast(existing ? 'Field updated' : 'Field added');
      onSaved();
      onClose();
    },
    onError: (e) => setErrors(Object.keys(fieldErrors(e)).length ? fieldErrors(e) : { label: errorMessage(e) }),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title={existing ? `Edit “${existing.label}”` : `New ${initial.entity} field`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            {existing ? 'Save field' : 'Add field'}
          </Button>
        </>
      }
    >
      <Input label="Field name" required maxLength={60} value={label} onChange={(e) => setLabel(e.target.value)} error={errors.label} placeholder="e.g. Industry" />
      <Select label="Type" value={type} onChange={(e) => setType(e.target.value as CustomFieldType)} disabled={!!existing} hint={existing ? "A field's type can't change once created." : undefined}>
        {CUSTOM_FIELD_TYPES.map((t) => (
          <option key={t} value={t}>
            {TYPE_LABEL[t]}
          </option>
        ))}
      </Select>
      {type === 'select' && (
        <Textarea label="Options" hint="One per line." rows={5} value={options} onChange={(e) => setOptions(e.target.value)} error={errors.options} />
      )}
    </Dialog>
  );
}

/* ================================================================= Email templates */

export function TemplatesSettings() {
  const { session, can } = useAuthed();
  const { byId } = useMembers();
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: ['templates'], queryFn: () => api.listTemplates() });
  const [editing, setEditing] = useState<EmailTemplate | 'new' | null>(null);
  const [removing, setRemoving] = useState<EmailTemplate | null>(null);
  const del = useMutation({
    mutationFn: (id: string) => api.deleteTemplate(id),
    onSuccess: () => {
      toast('Template deleted');
      setRemoving(null);
      qc.invalidateQueries({ queryKey: ['templates'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });
  const mayEdit = (t: EmailTemplate) => t.createdBy === session.user.id || can('workspace.configure');

  return (
    <SettingsFrame title="Email templates" subtitle="Saved messages the whole team can use from any lead or deal. Details like the contact's name are filled in for you.">
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 16 }}>
        <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
          New template
        </Button>
      </div>
      {q.isLoading ? (
        <TableSkeleton rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <EmptyState icon="mail" title="No templates yet" body="Create one for the emails you send most, like a follow-up after a demo." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Subject</th>
                <th>Made by</th>
                <th>Updated</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {q.data.map((t) => (
                <tr key={t.id}>
                  <td className="cell-primary">{t.name}</td>
                  <td className="muted" style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {t.subject}
                  </td>
                  <td>{byId(t.createdBy)?.name ?? 'Former member'}</td>
                  <td className="muted">{relativeTime(t.updatedAt)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>
                      {mayEdit(t) ? 'Edit' : 'View'}
                    </Button>
                    {mayEdit(t) && (
                      <Button size="sm" variant="ghost" onClick={() => setRemoving(t)}>
                        Delete
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <TemplateDialog template={editing === 'new' ? null : editing} readOnly={editing !== 'new' && !mayEdit(editing)} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!removing}
        title={`Delete “${removing?.name}”?`}
        body="Nobody will be able to use this template any more. Emails already logged are not affected."
        confirmLabel="Delete template"
        tone="danger"
        loading={del.isPending}
        onConfirm={() => removing && del.mutate(removing.id)}
        onClose={() => setRemoving(null)}
      />
    </SettingsFrame>
  );
}

const SAMPLE: Record<string, string> = {
  'contact.firstName': 'Elena',
  'contact.name': 'Elena Marsh',
  'contact.company': 'Aurelia Interiors',
  'contact.email': 'elena@aurelia.example.com',
  'deal.title': 'Aurelia Interiors — design studio expansion',
  'deal.amount': '£22,000',
};

function TemplateDialog({ template, readOnly, onClose }: { template: EmailTemplate | null; readOnly: boolean; onClose: () => void }) {
  const { session } = useAuthed();
  const qc = useQueryClient();
  const toast = useToast();
  const [form, setForm] = useState({ name: template?.name ?? '', subject: template?.subject ?? '', body: template?.body ?? '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(false);
  const save = useMutation({
    mutationFn: () => api.saveTemplate(template?.id ?? null, form),
    onSuccess: () => {
      toast(template ? 'Template saved' : 'Template created');
      qc.invalidateQueries({ queryKey: ['templates'] });
      onClose();
    },
    onError: (e) => (e instanceof ApiError && e.fields ? setErrors(e.fields) : toast(errorMessage(e), 'error')),
  });
  const vars = { ...SAMPLE, 'me.firstName': session.user.name.split(' ')[0], 'me.name': session.user.name, 'workspace.name': session.workspace.name };
  const insert = (key: string) => setForm((f) => ({ ...f, body: `${f.body}{{${key}}}` }));

  return (
    <Dialog
      open
      onClose={onClose}
      title={readOnly ? form.name : template ? 'Edit template' : 'New template'}
      footer={
        <>
          <Button variant="ghost" onClick={() => setPreview((p) => !p)}>
            {preview ? 'Back to editing' : 'Preview'}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {readOnly ? 'Close' : 'Cancel'}
          </Button>
          {!readOnly && (
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
              Save template
            </Button>
          )}
        </>
      }
    >
      {preview ? (
        <div className="stack-sm">
          <p className="xs muted" style={{ margin: 0 }}>
            Preview with example details:
          </p>
          <div className="card" style={{ background: 'var(--surface-2)' }}>
            <div className="small" style={{ fontWeight: 600, marginBottom: 8 }}>
              {renderTemplate(form.subject, vars)}
            </div>
            <div className="small" style={{ whiteSpace: 'pre-wrap' }}>
              {renderTemplate(form.body, vars)}
            </div>
          </div>
        </div>
      ) : (
        <>
          <Input label="Template name" required maxLength={80} value={form.name} readOnly={readOnly} onChange={(e) => setForm({ ...form, name: e.target.value })} error={errors.name} />
          <Input label="Subject" required maxLength={200} value={form.subject} readOnly={readOnly} onChange={(e) => setForm({ ...form, subject: e.target.value })} error={errors.subject} />
          <Textarea label="Message" required rows={9} maxLength={5000} value={form.body} readOnly={readOnly} onChange={(e) => setForm({ ...form, body: e.target.value })} error={errors.body} />
          {!readOnly && (
            <div>
              <div className="xs muted" style={{ marginBottom: 6 }}>
                Insert a detail:
              </div>
              <div className="row-wrap" style={{ gap: 6 }}>
                {TEMPLATE_VARIABLES.map((v) => (
                  <button key={v.key} type="button" className="chip" onClick={() => insert(v.key)}>
                    {v.label}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}

/* ================================================================= Automations */

type TriggerType = RuleTrigger['type'];
type ActionType = RuleAction['type'];
const TRIGGER_LABEL: Record<TriggerType, string> = {
  'lead.created': 'A new lead is added',
  'form.submitted': 'Someone fills in the website form',
  'lead.status_changed': 'A lead changes status',
  'deal.stage_entered': 'A deal moves to a stage',
  'deal.won': 'A deal is marked won',
  'deal.lost': 'A deal is marked lost',
};
const ACTION_LABEL: Record<ActionType, string> = {
  create_follow_up: 'Create a follow-up for the owner',
  notify: 'Send a notification',
  assign_round_robin: 'Share the lead between people in turn',
};

export function AutomationsSettings() {
  const qc = useQueryClient();
  const toast = useToast();
  const { byId } = useMembers();
  const q = useQuery({ queryKey: ['rules'], queryFn: () => api.listRules() });
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  const [editing, setEditing] = useState<AutomationRule | 'new' | null>(null);
  const [removing, setRemoving] = useState<AutomationRule | null>(null);
  const stageLabel = (id: string) => pipelines.data?.flatMap((p) => p.stages).find((s) => s.id === id)?.label;
  const toggle = useMutation({
    mutationFn: (r: AutomationRule) => api.saveRule(r.id, { name: r.name, enabled: !r.enabled, trigger: r.trigger, action: r.action }),
    onSuccess: (r) => {
      toast(r.enabled ? `“${r.name}” switched on` : `“${r.name}” paused`);
      qc.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (e) => toast(firstError(e), 'error'),
  });
  const del = useMutation({
    mutationFn: (id: string) => api.deleteRule(id),
    onSuccess: () => {
      toast('Automation deleted');
      setRemoving(null);
      qc.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  return (
    <SettingsFrame title="Automations" subtitle="Simple “when this happens, do that” rules. They run straight away, for every person on the team.">
      <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 16 }}>
        <Button variant="primary" icon="plus" onClick={() => setEditing('new')}>
          New automation
        </Button>
      </div>
      {q.isLoading ? (
        <TableSkeleton rows={3} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data?.length ? (
        <EmptyState icon="pulse" title="No automations yet" body="For example: when a deal moves to Proposal, create a follow-up in 3 days." />
      ) : (
        <div className="stack-sm">
          {q.data.map((r) => (
            <section key={r.id} className="card rule-card" aria-label={r.name}>
              <div className="row between" style={{ alignItems: 'flex-start', gap: 16 }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="row" style={{ gap: 8, marginBottom: 6 }}>
                    <strong>{r.name}</strong>
                    <Badge tone={r.enabled ? 'success' : 'default'}>{r.enabled ? 'On' : 'Paused'}</Badge>
                  </div>
                  <div className="small">
                    <span className="muted">When</span> {describeTrigger(r.trigger, stageLabel).replace(/^A /, 'a ')}
                  </div>
                  <div className="small">
                    <span className="muted">Then</span> {describeAction(r.action, (id) => byId(id)?.name).replace(/^./, (c) => c.toLowerCase())}
                  </div>
                  <div className="xs muted" style={{ marginTop: 6 }}>
                    {r.runCount ? `Ran ${r.runCount} time${r.runCount === 1 ? '' : 's'} · last ${relativeTime(r.lastRunAt)}` : 'Has not run yet'}
                  </div>
                </div>
                <div className="row" style={{ gap: 4 }}>
                  <input
                    className="toggle"
                    type="checkbox"
                    role="switch"
                    title={r.enabled ? 'Pause' : 'Switch on'}
                    checked={r.enabled}
                    disabled={toggle.isPending}
                    aria-label={`${r.name} is ${r.enabled ? 'on' : 'paused'}`}
                    onChange={() => toggle.mutate(r)}
                  />
                  <Button size="sm" variant="ghost" onClick={() => setEditing(r)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRemoving(r)}>
                    Delete
                  </Button>
                </div>
              </div>
            </section>
          ))}
        </div>
      )}
      <p className="xs muted" style={{ marginTop: 16 }}>
        Rules run when someone makes the change in LeadPulse (not for CSV imports). A rule's own actions never start other rules.
      </p>
      {editing && <RuleDialog rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!removing}
        title={`Delete “${removing?.name}”?`}
        body="It stops running straight away. Follow-ups and notifications it already created stay."
        confirmLabel="Delete automation"
        tone="danger"
        loading={del.isPending}
        onConfirm={() => removing && del.mutate(removing.id)}
        onClose={() => setRemoving(null)}
      />
    </SettingsFrame>
  );
}

function RuleDialog({ rule, onClose }: { rule: AutomationRule | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { assignable } = useMembers();
  const pipelines = useQuery({ queryKey: ['pipelines'], queryFn: () => api.listPipelines() });
  const stages = pipelines.data?.flatMap((p) => p.stages.map((s) => ({ ...s, pipeline: p.name }))) ?? [];
  const multiPipeline = (pipelines.data?.length ?? 0) > 1;

  const [name, setName] = useState(rule?.name ?? '');
  const [tType, setTType] = useState<TriggerType>(rule?.trigger.type ?? 'deal.stage_entered');
  const [source, setSource] = useState(rule?.trigger.type === 'lead.created' ? (rule.trigger.source ?? '') : '');
  const [status, setStatus] = useState(rule?.trigger.type === 'lead.status_changed' ? rule.trigger.status : 'qualified');
  const [stageId, setStageId] = useState(rule?.trigger.type === 'deal.stage_entered' ? rule.trigger.stageId : '');
  const [aType, setAType] = useState<ActionType>(rule?.action.type ?? 'create_follow_up');
  const [days, setDays] = useState(String(rule?.action.type === 'create_follow_up' ? rule.action.days : 3));
  const [note, setNote] = useState(rule?.action.type === 'create_follow_up' ? rule.action.note : '');
  const [who, setWho] = useState<'owner' | 'managers'>(rule?.action.type === 'notify' ? rule.action.who : 'owner');
  const [message, setMessage] = useState(rule?.action.type === 'notify' ? rule.action.message : '');
  const [people, setPeople] = useState<string[]>(rule?.action.type === 'assign_round_robin' ? rule.action.userIds : []);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!stageId && stages.length) setStageId(stages.find((s) => s.outcome === 'open')?.id ?? stages[0].id);
  }, [stages, stageId]);
  // Round-robin only exists for website enquiries.
  const actions = (Object.keys(ACTION_LABEL) as ActionType[]).filter((a) => a !== 'assign_round_robin' || tType === 'form.submitted');
  useEffect(() => {
    if (!actions.includes(aType)) setAType('create_follow_up');
  }, [tType]); // eslint-disable-line react-hooks/exhaustive-deps

  const input = useMemo<RuleInput>(() => {
    const trigger: RuleTrigger =
      tType === 'lead.created'
        ? { type: tType, ...(source ? { source } : {}) }
        : tType === 'lead.status_changed'
          ? { type: tType, status }
          : tType === 'deal.stage_entered'
            ? { type: tType, stageId }
            : { type: tType };
    const action: RuleAction =
      aType === 'create_follow_up'
        ? { type: aType, days: Number(days), note }
        : aType === 'notify'
          ? { type: aType, who, message }
          : { type: aType, userIds: people };
    return { name, enabled: rule?.enabled ?? true, trigger, action };
  }, [name, tType, source, status, stageId, aType, days, note, who, message, people, rule]);

  const dirty = JSON.stringify(input) !== JSON.stringify(rule ? { name: rule.name, enabled: rule.enabled, trigger: rule.trigger, action: rule.action } : null);
  useDirtyGuard(dirty && !!rule);

  const save = useMutation({
    mutationFn: () => api.saveRule(rule?.id ?? null, input),
    onSuccess: () => {
      toast(rule ? 'Automation saved' : 'Automation created');
      qc.invalidateQueries({ queryKey: ['rules'] });
      onClose();
    },
    onError: (e) => setError(firstError(e)),
  });

  return (
    <Dialog
      open
      onClose={onClose}
      title={rule ? 'Edit automation' : 'New automation'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={save.isPending}
            onClick={() => {
              if (aType === 'create_follow_up' && !/^\d+$/.test(days)) return setError('Enter a whole number of days');
              setError('');
              save.mutate();
            }}
          >
            Save automation
          </Button>
        </>
      }
    >
      {error && (
        <div className="alert alert-danger" role="alert">
          {error}
        </div>
      )}
      <Input label="Name" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Chase proposals" />
      <fieldset className="rule-step">
        <legend>When</legend>
        <Select label="Something happens" value={tType} onChange={(e) => setTType(e.target.value as TriggerType)}>
          {(Object.keys(TRIGGER_LABEL) as TriggerType[]).map((t) => (
            <option key={t} value={t}>
              {TRIGGER_LABEL[t]}
            </option>
          ))}
        </Select>
        {tType === 'lead.created' && (
          <Select label="From source" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Any source</option>
            {LEAD_SOURCES.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </Select>
        )}
        {tType === 'lead.status_changed' && (
          <Select label="New status" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
            {LEAD_STATUSES.filter((s) => s !== 'converted').map((s) => (
              <option key={s} value={s}>
                {s[0].toUpperCase() + s.slice(1)}
              </option>
            ))}
          </Select>
        )}
        {tType === 'deal.stage_entered' && (
          <Select label="Stage" value={stageId} onChange={(e) => setStageId(e.target.value)}>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {multiPipeline ? `${s.pipeline} · ${s.label}` : s.label}
              </option>
            ))}
          </Select>
        )}
      </fieldset>
      <fieldset className="rule-step">
        <legend>Then</legend>
        <Select label="Do this" value={aType} onChange={(e) => setAType(e.target.value as ActionType)}>
          {actions.map((a) => (
            <option key={a} value={a}>
              {ACTION_LABEL[a]}
            </option>
          ))}
        </Select>
        {aType === 'create_follow_up' && (
          <>
            <Input label="Due after (days)" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ''))} hint="0 means in one hour." />
            <Input label="Follow-up note" maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Check the proposal has been read" />
          </>
        )}
        {aType === 'notify' && (
          <>
            <Select label="Who" value={who} onChange={(e) => setWho(e.target.value as 'owner' | 'managers')}>
              <option value="owner">The record's owner</option>
              <option value="managers">All managers and owners</option>
            </Select>
            <Input label="Message" maxLength={200} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="e.g. Big deal won — say thanks" />
          </>
        )}
        {aType === 'assign_round_robin' && (
          <div className="field">
            <span className="label">Share between</span>
            <div className="stack-sm">
              {assignable.map((m) => (
                <label key={m.id} className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                  <input type="checkbox" checked={people.includes(m.id)} onChange={(e) => setPeople((p) => (e.target.checked ? [...p, m.id] : p.filter((x) => x !== m.id)))} />
                  {m.name}
                </label>
              ))}
            </div>
            <span className="hint">Each new enquiry goes to the next person in this list.</span>
          </div>
        )}
      </fieldset>
    </Dialog>
  );
}

/* ================================================================= Website lead form */

export function LeadFormSettingsPage() {
  const qc = useQueryClient();
  const toast = useToast();
  const { assignable } = useMembers();
  const q = useQuery({ queryKey: ['lead-form'], queryFn: () => api.getLeadForm() });
  const [form, setForm] = useState<{ enabled: boolean; ownerId: string; title: string; intro: string; thankYou: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [rotating, setRotating] = useState(false);
  useEffect(() => {
    if (q.data && !form) setForm({ enabled: q.data.enabled, ownerId: q.data.ownerId, title: q.data.title, intro: q.data.intro, thankYou: q.data.thankYou });
  }, [q.data, form]);
  const dirty = !!form && !!q.data && JSON.stringify(form) !== JSON.stringify({ enabled: q.data.enabled, ownerId: q.data.ownerId, title: q.data.title, intro: q.data.intro, thankYou: q.data.thankYou });
  useDirtyGuard(dirty);

  const save = useMutation({
    mutationFn: () => api.saveLeadForm(form!),
    onSuccess: (f) => {
      qc.setQueryData(['lead-form'], f);
      setErrors({});
      toast('Website form saved');
    },
    onError: (e) => (e instanceof ApiError && e.fields ? setErrors(e.fields) : toast(errorMessage(e), 'error')),
  });
  const rotate = useMutation({
    mutationFn: () => api.rotateLeadFormKey(),
    onSuccess: (f) => {
      qc.setQueryData(['lead-form'], f);
      setRotating(false);
      toast('New link created. The old link no longer works.');
    },
    onError: (e) => toast(errorMessage(e), 'error'),
  });

  const link = q.data ? `${window.location.origin}/f/${q.data.publicKey}` : '';
  const embed = `<iframe src="${link}" title="Contact form" width="100%" height="640" style="border:0"></iframe>`;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast('Could not copy. Select the text and copy it yourself.', 'error');
    }
  };

  return (
    <SettingsFrame title="Website form" subtitle="A contact form for your own website. Every enquiry becomes a new lead in LeadPulse.">
      {q.isLoading || !form ? (
        <TableSkeleton rows={4} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="grid-2" style={{ alignItems: 'start' }}>
          <section className="card stack">
            <label className="row" style={{ gap: 10, cursor: 'pointer' }}>
              <input className="toggle" type="checkbox" role="switch" checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
              <span>
                <strong>{form.enabled ? 'Form is on' : 'Form is off'}</strong>
                <span className="xs muted" style={{ display: 'block' }}>
                  {form.enabled ? 'Visitors can send enquiries.' : 'The link shows “not available”.'}
                </span>
              </span>
            </label>
            <Select label="New enquiries go to" value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })} error={errors.ownerId} hint="An automation can share them between people instead.">
              {assignable.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
            <Input label="Form title" maxLength={80} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} error={errors.title} />
            <Textarea label="Introduction" rows={3} maxLength={300} value={form.intro} onChange={(e) => setForm({ ...form, intro: e.target.value })} error={errors.intro} />
            <Textarea label="Thank-you message" rows={2} maxLength={300} value={form.thankYou} onChange={(e) => setForm({ ...form, thankYou: e.target.value })} error={errors.thankYou} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="primary" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()}>
                Save form
              </Button>
            </div>
          </section>
          <section className="card stack">
            <h2 className="card-title">Put it on your website</h2>
            <div className="field">
              <span className="label">Link to the form</span>
              <div className="row" style={{ gap: 8 }}>
                <input className="input grow" readOnly value={link} aria-label="Form link" onFocus={(e) => e.target.select()} />
                <Button size="sm" onClick={() => copy(link, 'Link')}>
                  Copy
                </Button>
              </div>
            </div>
            <div className="field">
              <span className="label">Or embed it in a page</span>
              <textarea className="textarea mono" readOnly rows={3} value={embed} aria-label="Embed code" onFocus={(e) => e.target.select()} />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <Button size="sm" onClick={() => copy(embed, 'Embed code')}>
                  Copy embed code
                </Button>
              </div>
            </div>
            <div className="row-wrap">
              <a className="btn btn-sm" href={link} target="_blank" rel="noopener noreferrer">
                Open the form
              </a>
              <Button size="sm" variant="ghost" onClick={() => setRotating(true)}>
                Create a new link
              </Button>
            </div>
            <p className="xs muted" style={{ margin: 0 }}>
              Spam protection is built in. If someone with an existing email writes again, their message is added to that lead instead of making a duplicate. To route enquiries automatically, see{' '}
              <Link to="/app/settings/automations">Automations</Link>.
            </p>
          </section>
        </div>
      )}
      <ConfirmDialog
        open={rotating}
        title="Create a new form link?"
        body="The current link and embed code will stop working straight away. You'll need to update your website with the new one."
        confirmLabel="Create new link"
        tone="danger"
        loading={rotate.isPending}
        onConfirm={() => rotate.mutate()}
        onClose={() => setRotating(false)}
      />
    </SettingsFrame>
  );
}
