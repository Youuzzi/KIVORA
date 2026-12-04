'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import { ContentEntryEditor, type ContentEditorAction } from '../../../../components/content-entry-editor';
import { useCustomerWorkspace } from '../../../../components/customer-workspace-provider';
import {
  getContentEntry,
  saveContentEntry,
  transitionContentEntry,
  type ContentEntryAction,
} from '../../../../lib/content-api';
import { normalizeContentValues, type ContentEntry } from '../../../../lib/content-types';

export default function EditCustomerContentEntryPage() {
  const params = useParams<{ entryId: string }>();
  const entryId = params.entryId;
  const { session } = useCustomerWorkspace();
  const [entry, setEntry] = useState<ContentEntry | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadEntry = useCallback(async () => {
    const current = await getContentEntry(entryId);
    setEntry(current);
    setValues(current.revisions[0]?.content ?? {});
  }, [entryId]);

  useEffect(() => {
    let active = true;
    getContentEntry(entryId)
      .then((current) => {
        if (!active) return;
        setEntry(current);
        setValues(current.revisions[0]?.content ?? {});
      })
      .catch(() => {
        if (active) setError('This entry is not available in your workspace.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [entryId]);

  const status = entry?.status ?? 'DRAFT';
  const canEdit = status === 'DRAFT' || status === 'CHANGES_REQUESTED';
  const isEditor = session.role !== 'AUTHOR';

  async function runAction(action: ContentEntryAction) {
    if (!entry) return;
    setSaving(true);
    setError('');
    try {
      await transitionContentEntry(entry.id, action, entry.currentRevisionNumber);
      await loadEntry();
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The editorial action could not be completed.');
    } finally {
      setSaving(false);
    }
  }

  const actions = useMemo<ContentEditorAction[]>(() => {
    if (!entry || status === 'ARCHIVED') return [];
    const next: ContentEditorAction[] = [];

    if (status === 'DRAFT' || status === 'CHANGES_REQUESTED') {
      next.push({
        key: 'submit-review',
        label: 'Submit for review',
        onClick: () => void runAction('submit-review'),
      });
      if (isEditor) {
        next.push({
          key: 'archive',
          label: 'Archive entry',
          onClick: () => void runAction('archive'),
          secondary: true,
        });
      }
    }

    if (status === 'IN_REVIEW' && isEditor) {
      next.push({
        key: 'request-changes',
        label: 'Request changes',
        onClick: () => void runAction('request-changes'),
        secondary: true,
      });
      next.push({
        key: 'publish',
        label: 'Publish current revision',
        onClick: () => void runAction('publish'),
      });
    }

    if (status === 'PUBLISHED' && isEditor) {
      next.push({
        key: 'unpublish',
        label: 'Unpublish entry',
        onClick: () => void runAction('unpublish'),
        secondary: true,
      });
    }

    return next;
  }, [entry, isEditor, status]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!entry) return;
    setSaving(true);
    setError('');
    try {
      const updated = await saveContentEntry(entry.id, {
        expectedRevisionNumber: entry.currentRevisionNumber,
        content: normalizeContentValues(entry.contentType.fieldSchema.fields, values),
      });
      setEntry(updated);
      setValues(updated.revisions[0]?.content ?? values);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : 'The content could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <div className="customer-list-loading">Loading entry…</div>;

  if (!entry) {
    return (
      <div className="customer-page-stack">
        <p className="customer-inline-error" role="alert">{error || 'This entry is not available.'}</p>
        <a className="customer-subtle-link" href="/workspace/content">← Back to library</a>
      </div>
    );
  }

  const statusNote =
    status === 'PUBLISHED'
      ? 'Unpublish this entry before editing. The current published revision remains live until withdrawn.'
      : status === 'IN_REVIEW'
        ? 'This entry is in review. An editor must request changes before it can be edited.'
        : status === 'ARCHIVED'
          ? 'Archived entries are read-only.'
          : '';

  return (
    <ContentEntryEditor
      heading="Edit content."
      description="Changes are saved as a new immutable revision."
      contentTypeName={entry.contentType.displayName}
      fields={entry.contentType.fieldSchema.fields}
      values={values}
      slug={entry.slug}
      onSlugChange={() => undefined}
      slugReadOnly
      submitDisabled={!canEdit}
      onFieldChange={(key, value) => setValues((current) => ({ ...current, [key]: value }))}
      onSubmit={handleSubmit}
      submitLabel="Save new revision"
      saving={saving}
      error={error}
      status={status}
      revisionNumber={entry.currentRevisionNumber}
      actions={actions}
      extra={statusNote ? <p className="customer-editor-note">{statusNote}</p> : null}
    />
  );
}
