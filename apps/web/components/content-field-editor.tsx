'use client';

import type { ContentFieldDefinition } from '../lib/content-types';

interface ContentFieldEditorProps {
  fields: ContentFieldDefinition[];
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
}

function dateTimeLocalValue(value: unknown): string {
  if (typeof value !== 'string' || !value) {
    return '';
  }

  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) {
    return '';
  }

  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}

export function ContentFieldEditor({
  fields,
  values,
  onChange,
}: ContentFieldEditorProps) {
  return (
    <div className="content-field-grid">
      {fields.map((field) => {
        const value = values[field.key];

        return (
          <label className="content-dynamic-field" key={field.key}>
            <span className="content-dynamic-label">
              {field.label}
              {field.required ? <i>Required</i> : null}
            </span>

            {field.kind === 'boolean' ? (
              <span className="content-checkbox-control">
                <input
                  type="checkbox"
                  checked={Boolean(value)}
                  onChange={(event) => onChange(field.key, event.target.checked)}
                />
                <span>{value ? 'Enabled' : 'Disabled'}</span>
              </span>
            ) : field.kind === 'single_select' ? (
              <select
                value={typeof value === 'string' ? value : ''}
                onChange={(event) => onChange(field.key, event.target.value)}
                required={field.required}
              >
                {!field.required ? <option value="">No selection</option> : null}
                {(field.allowedValues ?? []).map((option) => (
                  <option value={option} key={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : field.kind === 'multi_select' ? (
              <select
                multiple
                value={Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []}
                onChange={(event) =>
                  onChange(
                    field.key,
                    Array.from(event.target.selectedOptions, (option) => option.value),
                  )
                }
              >
                {(field.allowedValues ?? []).map((option) => (
                  <option value={option} key={option}>
                    {option}
                  </option>
                ))}
              </select>
            ) : field.kind === 'long_text' || field.kind === 'rich_text' ? (
              <textarea
                value={typeof value === 'string' ? value : ''}
                onChange={(event) => onChange(field.key, event.target.value)}
                rows={field.kind === 'rich_text' ? 9 : 4}
                minLength={field.minLength}
                maxLength={field.maxLength}
                required={field.required}
              />
            ) : (
              <input
                type={
                  field.kind === 'integer' || field.kind === 'decimal'
                    ? 'number'
                    : field.kind === 'date'
                      ? 'date'
                      : field.kind === 'datetime'
                        ? 'datetime-local'
                        : 'text'
                }
                step={field.kind === 'integer' ? 1 : field.kind === 'decimal' ? 'any' : undefined}
                min={field.min}
                max={field.max}
                minLength={field.minLength}
                maxLength={field.maxLength}
                value={
                  field.kind === 'datetime'
                    ? dateTimeLocalValue(value)
                    : typeof value === 'string' || typeof value === 'number'
                      ? String(value)
                      : ''
                }
                onChange={(event) => onChange(field.key, event.target.value)}
                required={field.required}
              />
            )}

            {field.helpText ? <small>{field.helpText}</small> : null}
            {field.kind === 'datetime' ? (
              <small>Entered in your local timezone and stored as UTC.</small>
            ) : null}
          </label>
        );
      })}
    </div>
  );
}
