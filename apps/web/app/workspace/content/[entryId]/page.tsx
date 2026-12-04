'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useParams } from 'next/navigation';
import { ContentEntryEditor, type ContentEditorAction } from '../../../../components/content-entry-editor';
import { useCustomerWorkspace } from '../../../../components/customer-workspace-provider';
import {
  getContentEntry,
  getContentEntryRevision,
  listContentEntryRevisions,
  saveContentEntry,
  transitionContentEntry,
  type ContentEntryAction,
} from '../../../../lib/content-api';
import {
  normalizeContentValues,
  type ContentEntry,
  type ContentRevision,
  type ContentRevisionSummary,
} from '../../../../lib/content-types';

const REVISION_PAGE_SIZE = 10;

function displayRevisionValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.map(String).join(', ');
  if (typeof value === 'object') return JSON.stringify(value) ?? String(value);
  return String(value);
}

export default function EditCustomerContentEntryPage() {
  const params = useParams<{ entryId: string }>();
  const entryId = params.entryId;
  const { session } = useCustomerWorkspace();
  const snapshotRequestId = useRef(0);
  const [entry, setEntry] = useState<ContentEntry | null>(null);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [revisions, setRevisions] = useState<ContentRevisionSummary[]>([]);
  const [selectedRevision, setSelectedRevision] = useState<ContentRevisionSummary | null>(null);
  const [selectedRevisionContent, setSelectedRevisionContent] = useState<Record<string, unknown> | null>(null);
  const [snapshotLoading, setSnapshotLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState('');
  const [historyPage, setHistoryPage] = useState(1);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadEntry = useCallback(async () => {
    const current = await getContentEntry(entryId);
    setEntry(current);
    setValues(current.revisions[0]?.content ?? {});
  }, [entryId]);

  const loadRevisionPage = useCallback(async (page: number) => {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const result = await listContentEntryRevisions(entryId, page, REVISION_PAGE_SIZE);
      setRevisions(result.items);
      setHistoryTotal(result.total);
    } catch (requestError) {
      setHistoryError(
        requestError instanceof Error
          ? requestError.message
          : 'Revision history could not be loaded.',
      );
    } finally {
      setHistoryLoading(false);
    }
  }, [entryId]);

  const loadRevisionSnapshot = useCallback(async (revision: ContentRevisionSummary) => {
    const requestId = snapshotRequestId.current + 1;
    snapshotRequestId.current = requestId;
    setSelectedRevision(revision);
    setSelectedRevisionContent(null);
    setSnapshotError('');
    setSnapshotLoading(true);
    try {
      const snapshot: ContentRevision = await getContentEntryRevision(
        entryId,
        revision.revisionNumber,
      );
      if (snapshotRequestId.current === requestId) {
        setSelectedRevisionContent(snapshot.content);
      }
    } catch (requestError) {
      if (snapshotRequestId.current === requestId) {
        setSnapshotError(
          requestError instanceof Error
            ? requestError.message
            : 'The selected revision could not be loaded.',
        );
      }
    } finally {
      if (snapshotRequestId.current === requestId) setSnapshotLoading(false);
    }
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

  useEffect(() => {
    void loadRevisionPage(historyPage);
  }, [historyPage, loadRevisionPage]);

  const status = entry?.status ?? 'DRAFT';
  const canEdit = status === 'DRAFT' || status === 'CHANGES_REQUESTED';
  const isEditor = session.role !== 'AUTHOR';
  const totalHistoryPages = Math.max(1, Math.ceil(historyTotal / REVISION_PAGE_SIZE));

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
      setHistoryPage(1);
      setSelectedRevision(null);
      setSelectedRevisionContent(null);
      snapshotRequestId.current += 1;
      await loadRevisionPage(1);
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

  const revisionHistory = (
    <section className="customer-panel customer-revision-history">
      <div className="customer-panel-heading">
        <div>
          <p className="customer-eyebrow">VERSION HISTORY</p>
          <h2>{historyTotal} revisions</h2>
        </div>
      </div>
      {historyError ? <p className="customer-inline-error" role="alert">{historyError}</p> : null}
      {historyLoading ? (
        <div className="customer-list-loading">Loading revisions…</div>
      ) : revisions.length ? (
        <>
          <div className="customer-revision-list">
            {revisions.map((revision) => (
              <button
                className={selectedRevision?.id === revision.id ? 'customer-revision-item active' : 'customer-revision-item'}
                type="button"
                key={revision.id}
                onClick={() => void loadRevisionSnapshot(revision)}
              >
                <span>
                  <strong>Revision {revision.revisionNumber}</strong>
                  {revision.revisionNumber === entry.currentRevisionNumber ? <small>Current</small> : null}
                </span>
                <time dateTime={revision.createdAt}>{new Date(revision.createdAt).toLocaleString()}</time>
              </button>
            ))}
          </div>
          <div className="customer-revision-pagination">
            <span>Page {historyPage} of {totalHistoryPages}</span>
            <div>
              <button
                type="button"
                disabled={historyPage <= 1}
                onClick={() => setHistoryPage((page) => page - 1)}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={historyPage >= totalHistoryPages}
                onClick={() => setHistoryPage((page) => page + 1)}
              >
                Next
              </button>
            </div>
          </div>
        </>
      ) : (
        <p className="customer-editor-aside-copy">No revision snapshots are available.</p>
      )}
      {selectedRevision ? (
        <div className="customer-revision-snapshot">
          <div>
            <strong>Revision {selectedRevision.revisionNumber} snapshot</strong>
            <small>Schema v{selectedRevision.schemaVersion} · read-only</small>
          </div>
          {snapshotLoading ? <p className="customer-editor-aside-copy">Loading snapshot…</p> : null}
          {snapshotError ? <p className="customer-inline-error" role="alert">{snapshotError}</p> : null}
          {selectedRevisionContent
            ? entry.contentType.fieldSchema.fields.map((field) => (
                <div className="customer-revision-snapshot-field" key={field.key}>
                  <small>{field.label}</small>
                  <p>{displayRevisionValue(selectedRevisionContent[field.key])}</p>
                </div>
              ))
            : null}
        </div>
      ) : null}
    </section>
  );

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
      revisionHistory={revisionHistory}
    />
  );
}
