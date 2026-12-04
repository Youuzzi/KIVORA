'use client';

import type { FormEvent, ReactNode } from 'react';
import type { ContentEntryStatus, ContentFieldDefinition } from '../lib/content-types';
import { ContentFieldEditor } from './content-field-editor';

export interface ContentEditorAction {
  key: string;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  secondary?: boolean;
}

interface ContentEntryEditorProps {
  heading: string;
  description: string;
  contentTypeName: string;
  fields: ContentFieldDefinition[];
  values: Record<string, unknown>;
  slug: string;
  onSlugChange: (value: string) => void;
  slugReadOnly?: boolean;
  submitDisabled?: boolean;
  onFieldChange: (key: string, value: unknown) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  submitLabel: string;
  saving: boolean;
  error: string;
  status?: ContentEntryStatus;
  revisionNumber?: number;
  actions?: ContentEditorAction[];
  extra?: ReactNode;
  revisionHistory?: ReactNode;
}

function previewTitle(fields: ContentFieldDefinition[], values: Record<string, unknown>) {
  const titleField = fields.find((field) => field.key === 'title') ?? fields[0];
  const value = titleField ? values[titleField.key] : undefined;
  return typeof value === 'string' && value.trim() ? value : 'Your content title';
}

export function ContentEntryEditor({
  heading,
  description,
  contentTypeName,
  fields,
  values,
  slug,
  onSlugChange,
  slugReadOnly = false,
  submitDisabled = false,
  onFieldChange,
  onSubmit,
  submitLabel,
  saving,
  error,
  status = 'DRAFT',
  revisionNumber,
  actions = [],
  extra,
  revisionHistory,
}: ContentEntryEditorProps) {
  return (
    <div className="customer-page-stack">
      <section className="customer-page-heading">
        <div>
          <p className="customer-eyebrow">CONTENT / {contentTypeName.toUpperCase()}</p>
          <h1>{heading}</h1>
          <p>{description}</p>
        </div>
        <a className="customer-subtle-link" href="/workspace/content">← Back to library</a>
      </section>

      <div className="customer-editor-status-row">
        <span className={`customer-entry-status ${status.toLowerCase()}`}>
          {status.replace(/_/g, ' ').toLowerCase()}
        </span>
        <span>{revisionNumber ? `Revision ${revisionNumber}` : 'New entry'}</span>
      </div>

      <form className="customer-entry-editor-layout" onSubmit={onSubmit}>
        <section className="customer-panel customer-editor-fields-panel">
          <div className="customer-panel-heading">
            <div>
              <p className="customer-eyebrow">ENTRY FIELDS</p>
              <h2>{contentTypeName}</h2>
            </div>
            <span className="customer-schema-version">{fields.length} schema fields</span>
          </div>

          <label className="customer-dynamic-field customer-slug-field">
            <span className="content-dynamic-label">URL slug <i>Required</i></span>
            <div className="customer-slug-control">
              <span>/</span>
              <input
                value={slug}
                onChange={(event) => onSlugChange(event.target.value)}
                readOnly={slugReadOnly}
                placeholder="your-entry-slug"
                maxLength={128}
                pattern="[a-z0-9]+(-[a-z0-9]+)*"
                required
              />
            </div>
            <small>Lowercase words separated by hyphens.</small>
          </label>

          <ContentFieldEditor fields={fields} values={values} onChange={onFieldChange} />
          {extra}
          {error ? <p className="customer-inline-error" role="alert">{error}</p> : null}
          <div className="customer-editor-submit-row">
            <a className="customer-subtle-link" href="/workspace/content">Cancel</a>
            <button className="customer-primary-button" type="submit" disabled={saving || submitDisabled}>
              {saving ? 'Saving…' : submitLabel}
            </button>
          </div>
        </section>

        <aside className="customer-editor-aside">
          <section className="customer-panel">
            <div className="customer-panel-heading">
              <div>
                <p className="customer-eyebrow">WORKFLOW</p>
                <h2>Publishing</h2>
              </div>
            </div>
            <p className="customer-editor-aside-copy">
              {status === 'PUBLISHED'
                ? 'Unpublish this entry before editing.'
                : status === 'IN_REVIEW'
                  ? 'An editor can review this entry and request changes or publish it.'
                  : status === 'ARCHIVED'
                    ? 'This entry is archived and cannot be edited.'
                    : 'Drafts stay private until an authorized editor publishes them.'}
            </p>
            {actions.length ? (
              <div className="customer-editor-actions">
                {actions.map((action) => (
                  <button
                    className={action.secondary ? 'customer-secondary-button' : 'customer-primary-button'}
                    disabled={saving || action.disabled}
                    key={action.key}
                    type="button"
                    onClick={action.onClick}
                  >
                    {action.label}
                  </button>
                ))}
              </div>
            ) : null}
          </section>

          <section className="customer-panel customer-live-preview">
            <div className="customer-panel-heading">
              <div>
                <p className="customer-eyebrow">ENTRY PREVIEW</p>
                <h2>{contentTypeName}</h2>
              </div>
              <span className="customer-preview-indicator">Editor preview</span>
            </div>
            <div className="customer-preview-content">
              <span>{contentTypeName.toUpperCase()}</span>
              <h3>{previewTitle(fields, values)}</h3>
              {fields.slice(1, 4).map((field) => {
                const value = values[field.key];
                if (value === undefined || value === null || value === '') return null;
                const displayValue = Array.isArray(value) ? value.join(', ') : String(value);
                return (
                  <div className="customer-preview-field" key={field.key}>
                    <small>{field.label}</small>
                    <p>{displayValue}</p>
                  </div>
                );
              })}
              <small className="customer-preview-slug">/{slug || 'your-entry-slug'}</small>
            </div>
          </section>
          {revisionHistory}
        </aside>
      </form>
    </div>
  );
}
