'use client';

import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ContentEntryEditor } from '../../../../components/content-entry-editor';
import { listContentTypes, createContentEntry } from '../../../../lib/content-api';
import {
  createInitialContent,
  normalizeContentValues,
  type ContentType,
} from '../../../../lib/content-types';

export default function CreateContentEntryPage() {
  const router = useRouter();
  const [types, setTypes] = useState<ContentType[]>([]);
  const [selectedTypeId, setSelectedTypeId] = useState('');
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [slug, setSlug] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const selectedType = useMemo(
    () => types.find((type) => type.id === selectedTypeId) ?? null,
    [selectedTypeId, types],
  );

  useEffect(() => {
    let active = true;
    const requestedTypeId =
      typeof window === 'undefined'
        ? ''
        : new URLSearchParams(window.location.search).get('contentTypeId') ?? '';

    listContentTypes()
      .then((contentTypes) => {
        if (!active) return;
        const activeTypes = contentTypes.filter((type) => type.status === 'ACTIVE');
        setTypes(activeTypes);
        const initialType =
          activeTypes.find((type) => type.id === requestedTypeId) ?? activeTypes[0] ?? null;
        if (initialType) {
          setSelectedTypeId(initialType.id);
          setValues(createInitialContent(initialType.fieldSchema.fields));
        }
      })
      .catch(() => {
        if (active) setError('Content types could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  function changeContentType(contentTypeId: string) {
    const nextType = types.find((type) => type.id === contentTypeId);
    setSelectedTypeId(contentTypeId);
    setValues(nextType ? createInitialContent(nextType.fieldSchema.fields) : {});
  }

  function updateField(key: string, value: unknown) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedType) return;

    setSaving(true);
    setError('');
    try {
      const entry = await createContentEntry({
        contentTypeId: selectedType.id,
        slug: slug.trim(),
        content: normalizeContentValues(selectedType.fieldSchema.fields, values),
      });
      router.push(`/workspace/content/${entry.id}`);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : 'The content entry could not be created.',
      );
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="customer-list-loading">Loading content models…</div>;
  }

  if (!types.length) {
    return (
      <div className="customer-page-stack">
        <section className="customer-page-heading">
          <div>
            <p className="customer-eyebrow">CONTENT / NEW ENTRY</p>
            <h1>Start with a content type.</h1>
            <p>Define a reusable content model before creating your first entry.</p>
          </div>
        </section>
        <section className="customer-empty-state customer-panel">
          <span>✳</span>
          <h3>No active content types yet.</h3>
          <p>Create a content type to define the fields your entries will use.</p>
          <a href="/workspace/content-types/new">Create a content type ↗</a>
        </section>
      </div>
    );
  }

  if (!selectedType) {
    return <p className="customer-inline-error" role="alert">Select an active content type.</p>;
  }

  return (
    <ContentEntryEditor
      heading="Create an entry."
      description="Add content to your workspace using a reusable content model."
      contentTypeName={selectedType.displayName}
      fields={selectedType.fieldSchema.fields}
      values={values}
      slug={slug}
      onSlugChange={setSlug}
      onFieldChange={updateField}
      onSubmit={handleSubmit}
      submitLabel="Create draft"
      saving={saving}
      error={error}
      extra={
        <label className="customer-dynamic-field customer-type-selector">
          <span className="content-dynamic-label">Content type</span>
          <select value={selectedTypeId} onChange={(event) => changeContentType(event.target.value)}>
            {types.map((type) => (
              <option value={type.id} key={type.id}>{type.displayName}</option>
            ))}
          </select>
          <small>Changing the content type resets the unsaved field values.</small>
        </label>
      }
    />
  );
}
