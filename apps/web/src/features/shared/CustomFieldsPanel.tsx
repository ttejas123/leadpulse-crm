import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { formatCustomValue, type CustomEntity, type CustomFieldDef, type CustomValue, type CustomValues } from '@leadpulse/contracts';
import { api } from '@/lib/api';
import { ApiError, errorMessage } from '@/lib/errors';
import { useAuthed } from '@/app/session';
import { Button, Skeleton } from '@/components/ui';

export function useCustomFields(entity?: CustomEntity) {
  const q = useQuery({ queryKey: ['custom-fields'], queryFn: () => api.listCustomFields(), staleTime: 60_000 });
  const fields = (q.data ?? []).filter((f) => !entity || f.entity === entity).sort((a, b) => a.position - b.position);
  return { ...q, fields };
}

type Draft = Record<string, string | boolean>;
const toDraft = (fields: CustomFieldDef[], values?: CustomValues): Draft =>
  Object.fromEntries(fields.map((f) => [f.id, f.type === 'checkbox' ? values?.[f.id] === true : values?.[f.id] === undefined ? '' : String(values[f.id])]));

/**
 * Shows the workspace's custom fields for a lead or deal, with an inline editor.
 * `onSave` receives only the changed fields (value sets, null clears).
 */
export function CustomFieldsPanel({
  entity,
  values,
  canWrite,
  onSave,
}: {
  entity: CustomEntity;
  values?: CustomValues;
  canWrite: boolean;
  onSave: (patch: Record<string, CustomValue | null>) => Promise<unknown>;
}) {
  const { can } = useAuthed();
  const { fields, isLoading } = useCustomFields(entity);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Draft>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState('');

  useEffect(() => {
    if (!editing) setDraft(toDraft(fields, values));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, values, fields.length]);

  if (isLoading) return <Skeleton height={60} />;
  if (!fields.length) {
    if (!can('workspace.configure')) return null;
    return (
      <section className="card">
        <h2 className="card-title" style={{ marginBottom: 8 }}>
          More details
        </h2>
        <p className="small muted" style={{ margin: 0 }}>
          Add your own fields for {entity}s, such as Industry or Budget, in <Link to="/app/settings/fields">Settings → Custom fields</Link>.
        </p>
      </section>
    );
  }

  const initial = toDraft(fields, values);
  const changed = fields.filter((f) => draft[f.id] !== initial[f.id]);

  async function save() {
    const patch: Record<string, CustomValue | null> = {};
    for (const f of changed) {
      const v = draft[f.id];
      if (f.type === 'checkbox') patch[f.id] = v === true ? true : null;
      else if (v === '') patch[f.id] = null;
      else if (f.type === 'number') patch[f.id] = String(v);
      else patch[f.id] = String(v);
    }
    setSaving(true);
    setErrors({});
    setFormError('');
    try {
      await onSave(patch);
      setEditing(false);
    } catch (e) {
      if (e instanceof ApiError && e.fields) {
        const errs: Record<string, string> = {};
        for (const [k, v] of Object.entries(e.fields)) errs[k.replace(/^custom\./, '')] = v;
        setErrors(errs);
        if (e.status === 409) setFormError(e.message);
      } else setFormError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="card" aria-labelledby={`cf-${entity}`}>
      <div className="row between" style={{ marginBottom: 16 }}>
        <h2 id={`cf-${entity}`} className="card-title">
          More details
        </h2>
        {canWrite && !editing && (
          <Button size="sm" onClick={() => setEditing(true)}>
            Edit
          </Button>
        )}
      </div>
      {!editing ? (
        <dl className="dl">
          {fields.map((f) => {
            const text = formatCustomValue(f, values?.[f.id]);
            return (
              <div key={f.id} style={{ display: 'contents' }}>
                <dt>{f.label}</dt>
                <dd>{text || <span className="muted">—</span>}</dd>
              </div>
            );
          })}
        </dl>
      ) : (
        <form
          className="stack"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          {formError && (
            <div className="alert alert-warning" role="alert">
              {formError}
            </div>
          )}
          {fields.map((f) => (
            <FieldInput key={f.id} field={f} value={draft[f.id]} error={errors[f.id]} onChange={(v) => setDraft((d) => ({ ...d, [f.id]: v }))} />
          ))}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button type="button" variant="ghost" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={saving} disabled={!changed.length}>
              Save details
            </Button>
          </div>
        </form>
      )}
    </section>
  );
}

function FieldInput({ field, value, error, onChange }: { field: CustomFieldDef; value: string | boolean | undefined; error?: string; onChange: (v: string | boolean) => void }) {
  const id = `cfi-${field.id}`;
  if (field.type === 'checkbox')
    return (
      <div className="field">
        <label className="row" style={{ gap: 8, cursor: 'pointer' }} htmlFor={id}>
          <input id={id} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          <span>{field.label}</span>
        </label>
        {error && <span className="field-error">{error}</span>}
      </div>
    );
  return (
    <div className="field">
      <label className="label" htmlFor={id}>
        {field.label}
      </label>
      {field.type === 'select' ? (
        <select id={id} className="select" value={String(value ?? '')} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error || undefined}>
          <option value="">—</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
          {value && !field.options.includes(String(value)) && <option value={String(value)}>{String(value)} (no longer an option)</option>}
        </select>
      ) : (
        <input
          id={id}
          className="input"
          type={field.type === 'date' ? 'date' : 'text'}
          inputMode={field.type === 'number' ? 'decimal' : undefined}
          maxLength={field.type === 'text' ? 500 : 40}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error || undefined}
        />
      )}
      {error && <span className="field-error">{error}</span>}
    </div>
  );
}
