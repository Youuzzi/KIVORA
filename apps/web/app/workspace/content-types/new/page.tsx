'use client';

import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useCustomerWorkspace } from '../../../../components/customer-workspace-provider';
import { createContentType } from '../../../../lib/content-api';
import type { ContentFieldKind } from '../../../../lib/content-types';

interface FieldDraft {
  id: number;
  label: string;
  key: string;
  kind: ContentFieldKind;
  required: boolean;
  allowedValues: string;
  helpText: string;
}

const fieldKinds: Array<{ value: ContentFieldKind; label: string }> = [
  { value: 'short_text', label: 'Short text' },
  { value: 'long_text', label: 'Long text' },
  { value: 'rich_text', label: 'Rich text (plain text)' },
  { value: 'integer', label: 'Integer' },
  { value: 'decimal', label: 'Decimal' },
  { value: 'boolean', label: 'Boolean' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
  { value: 'single_select', label: 'Single select' },
  { value: 'multi_select', label: 'Multi select' },
];

function modelKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function fieldKey(value: string) {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

export default function CreateContentTypePage() {
  const router = useRouter();
  const { session } = useCustomerWorkspace();
  const [displayName, setDisplayName] = useState('');
  const [key, setKey] = useState('');
  const [description, setDescription] = useState('');
  const [fields, setFields] = useState<FieldDraft[]>([
    { id: 1, label: 'Title', key: 'title', kind: 'short_text', required: true, allowedValues: '', helpText: '' },
  ]);
  const [nextId, setNextId] = useState(2);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function updateField(id: number, update: Partial<FieldDraft>) {
    setFields((current) => current.map((field) => field.id === id ? { ...field, ...update } : field));
  }

  function addField() {
    if (fields.length >= 50) return;
    setFields((current) => [
      ...current,
      { id: nextId, label: '', key: '', kind: 'short_text', required: false, allowedValues: '', helpText: '' },
    ]);
    setNextId((current) => current + 1);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');

    const normalizedFields = fields.map((field) => {
      const common = {
        key: field.key,
        label: field.label.trim(),
        kind: field.kind,
        required: field.required,
        ...(field.helpText.trim() ? { helpText: field.helpText.trim() } : {}),
      };
      if (field.kind === 'single_select' || field.kind === 'multi_select') {
        return {
          ...common,
          allowedValues: field.allowedValues.split(',').map((value) => value.trim()).filter(Boolean),
        };
      }
      return common;
    });

    if (normalizedFields.some((field) => !field.key || !field.label)) {
      setError('Every field needs a label and a valid generated key.');
      return;
    }
    if (
      fields.some((field) => {
        if (field.kind !== 'single_select' && field.kind !== 'multi_select') return false;
        const options = field.allowedValues.split(',').map((value) => value.trim()).filter(Boolean);
        return options.length === 0 || new Set(options).size !== options.length;
      })
    ) {
      setError('Select fields need unique, non-empty options separated by commas.');
      return;
    }
    if (new Set(normalizedFields.map((field) => field.key)).size !== normalizedFields.length) {
      setError('Field labels must generate unique field keys.');
      return;
    }

    setSaving(true);
    try {
      const created = await createContentType({
        key: key || modelKey(displayName),
        displayName: displayName.trim(),
        description: description.trim() || null,
        fieldSchema: { fields: normalizedFields },
      });
      router.push(`/workspace/content/new?contentTypeId=${created.id}`);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The content type could not be created.');
    } finally {
      setSaving(false);
    }
  }

  if (session.role === 'AUTHOR') {
    return (
      <div className="customer-page-stack">
        <section className="customer-page-heading">
          <div>
            <p className="customer-eyebrow">CONTENT / CONTENT MODELS</p>
            <h1>Content model access.</h1>
            <p>Your role can use existing content types but cannot create or manage them.</p>
          </div>
        </section>
        <a className="customer-subtle-link" href="/workspace/content-types">← Back to content types</a>
      </div>
    );
  }

  return (
    <div className="customer-page-stack">
      <section className="customer-page-heading">
        <div>
          <p className="customer-eyebrow">CONTENT / CONTENT MODELS</p>
          <h1>Build a content type.</h1>
          <p>Define the reusable fields your team will use when creating entries.</p>
        </div>
        <a className="customer-subtle-link" href="/workspace/content">← Back to library</a>
      </section>

      <form className="customer-content-type-form customer-panel" onSubmit={handleSubmit}>
        <section className="customer-content-type-section">
          <div className="customer-panel-heading">
            <div><p className="customer-eyebrow">MODEL DETAILS</p><h2>Give this type a name</h2></div>
          </div>
          <div className="customer-model-grid">
            <label className="customer-dynamic-field">
              <span className="content-dynamic-label">Display name <i>Required</i></span>
              <input
                value={displayName}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                  if (!key || key === modelKey(displayName)) setKey(modelKey(event.target.value));
                }}
                placeholder="Articles"
                maxLength={120}
                required
              />
            </label>
            <label className="customer-dynamic-field">
              <span className="content-dynamic-label">API key <i>Required</i></span>
              <input value={key} onChange={(event) => setKey(modelKey(event.target.value))} maxLength={63} required />
              <small>Lowercase words separated by hyphens.</small>
            </label>
            <label className="customer-dynamic-field customer-model-description">
              <span className="content-dynamic-label">Description</span>
              <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={3} maxLength={500} />
            </label>
          </div>
        </section>

        <section className="customer-content-type-section">
          <div className="customer-panel-heading">
            <div><p className="customer-eyebrow">FIELD SCHEMA</p><h2>Shape your content</h2><p>Each field becomes an input in the entry editor.</p></div>
            <span className="customer-schema-version">{fields.length}/50 fields</span>
          </div>
          <div className="customer-model-fields">
            {fields.map((field, index) => (
              <article className="customer-model-field" key={field.id}>
                <div className="customer-model-field-top">
                  <span className="customer-model-field-number">{String(index + 1).padStart(2, '0')}</span>
                  <strong>Field definition</strong>
                  {fields.length > 1 ? <button type="button" onClick={() => setFields((current) => current.filter((item) => item.id !== field.id))}>Remove</button> : null}
                </div>
                <div className="customer-model-field-grid">
                  <label className="customer-dynamic-field">
                    <span className="content-dynamic-label">Field label <i>Required</i></span>
                    <input value={field.label} onChange={(event) => updateField(field.id, { label: event.target.value, key: fieldKey(event.target.value) })} maxLength={120} required />
                  </label>
                  <label className="customer-dynamic-field">
                    <span className="content-dynamic-label">Field key</span>
                    <input value={field.key} readOnly />
                  </label>
                  <label className="customer-dynamic-field">
                    <span className="content-dynamic-label">Field type</span>
                    <select value={field.kind} onChange={(event) => updateField(field.id, { kind: event.target.value as ContentFieldKind })}>
                      {fieldKinds.map((kind) => <option value={kind.value} key={kind.value}>{kind.label}</option>)}
                    </select>
                  </label>
                  <label className="customer-dynamic-field">
                    <span className="content-dynamic-label">Help text</span>
                    <input value={field.helpText} onChange={(event) => updateField(field.id, { helpText: event.target.value })} maxLength={256} />
                  </label>
                  <label className="customer-model-required">
                    <input type="checkbox" checked={field.required} onChange={(event) => updateField(field.id, { required: event.target.checked })} />
                    Required field
                  </label>
                  {field.kind === 'single_select' || field.kind === 'multi_select' ? (
                    <label className="customer-dynamic-field customer-model-options">
                      <span className="content-dynamic-label">Allowed values <i>Required</i></span>
                      <input value={field.allowedValues} onChange={(event) => updateField(field.id, { allowedValues: event.target.value })} placeholder="draft, in progress, complete" />
                      <small>Separate each option with a comma.</small>
                    </label>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
          <button className="customer-add-field-button" type="button" onClick={addField} disabled={fields.length >= 50}>+ Add a field</button>
        </section>

        {error ? <p className="customer-inline-error" role="alert">{error}</p> : null}
        <div className="customer-editor-submit-row">
          <a className="customer-subtle-link" href="/workspace/content">Cancel</a>
          <button className="customer-primary-button" type="submit" disabled={saving}>{saving ? 'Creating model…' : 'Create content type'}</button>
        </div>
      </form>
    </div>
  );
}
