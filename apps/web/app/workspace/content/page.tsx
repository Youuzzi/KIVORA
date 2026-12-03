'use client';

import { useEffect, useMemo, useState } from 'react';
import { listContentEntries, listContentTypes } from '../../../lib/content-api';
import type { ContentEntry, ContentEntryStatus, ContentType } from '../../../lib/content-types';

const statuses: Array<ContentEntryStatus | 'ALL'> = [
  'ALL',
  'DRAFT',
  'IN_REVIEW',
  'CHANGES_REQUESTED',
  'PUBLISHED',
  'ARCHIVED',
];

function entryTitle(entry: ContentEntry): string {
  const title = entry.revisions[0]?.content.title;
  return typeof title === 'string' && title.trim() ? title : entry.slug;
}

function readableStatus(status: string): string {
  return status.replace(/_/g, ' ').toLowerCase();
}

export default function CustomerContentLibraryPage() {
  const [entries, setEntries] = useState<ContentEntry[]>([]);
  const [types, setTypes] = useState<ContentType[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<ContentEntryStatus | 'ALL'>('ALL');
  const [contentTypeId, setContentTypeId] = useState('ALL');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    Promise.all([listContentEntries({ pageSize: 50 }), listContentTypes()])
      .then(([entryPage, contentTypes]) => {
        if (!active) return;
        setEntries(entryPage.items);
        setTypes(contentTypes);
      })
      .catch(() => {
        if (active) setError('The content library could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  const filteredEntries = useMemo(() => {
    const term = search.trim().toLowerCase();
    return entries.filter((entry) => {
      const matchesStatus = status === 'ALL' || entry.status === status;
      const matchesType = contentTypeId === 'ALL' || entry.contentTypeId === contentTypeId;
      const matchesSearch =
        !term ||
        entryTitle(entry).toLowerCase().includes(term) ||
        entry.slug.toLowerCase().includes(term);
      return matchesStatus && matchesType && matchesSearch;
    });
  }, [contentTypeId, entries, search, status]);

  return (
    <div className="customer-page-stack">
      <section className="customer-page-heading">
        <div>
          <p className="customer-eyebrow">CONTENT / LIBRARY</p>
          <h1>Your content, in one place.</h1>
          <p>Manage drafts, review progress, and published entries across this workspace.</p>
        </div>
        <a className="customer-primary-link" href="/workspace/content/new">
          New entry <span>↗</span>
        </a>
      </section>

      <section className="customer-content-toolbar">
        <label className="customer-search-field">
          <span aria-hidden="true">⌕</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search by title or slug"
            aria-label="Search content"
          />
        </label>
        <select
          value={contentTypeId}
          onChange={(event) => setContentTypeId(event.target.value)}
          aria-label="Filter by content type"
        >
          <option value="ALL">All content types</option>
          {types.map((type) => (
            <option value={type.id} key={type.id}>{type.displayName}</option>
          ))}
        </select>
      </section>

      <div className="customer-status-filters" role="group" aria-label="Filter by status">
        {statuses.map((item) => (
          <button
            className={status === item ? 'active' : ''}
            type="button"
            key={item}
            onClick={() => setStatus(item)}
          >
            {item === 'ALL' ? 'All' : readableStatus(item)}
          </button>
        ))}
      </div>

      {error ? <p className="customer-inline-error" role="alert">{error}</p> : null}

      <section className="customer-panel customer-library-panel">
        <div className="customer-panel-heading">
          <div>
            <p className="customer-eyebrow">YOUR LIBRARY</p>
            <h2>{filteredEntries.length} {filteredEntries.length === 1 ? 'entry' : 'entries'}</h2>
          </div>
          <span className="customer-library-count">
            {entries.length} loaded · tenant scoped
          </span>
        </div>

        {loading ? (
          <div className="customer-list-loading">Loading your content…</div>
        ) : filteredEntries.length ? (
          <div className="customer-table-wrap">
            <table className="customer-content-table">
              <thead>
                <tr>
                  <th>Entry</th>
                  <th>Content type</th>
                  <th>Status</th>
                  <th>Revision</th>
                  <th>Updated</th>
                  <th><span className="sr-only">Open entry</span></th>
                </tr>
              </thead>
              <tbody>
                {filteredEntries.map((entry) => (
                  <tr key={entry.id}>
                    <td>
                      <a className="customer-entry-title" href={`/workspace/content/${entry.id}`}>
                        {entryTitle(entry)}
                      </a>
                      <small>/{entry.slug}</small>
                    </td>
                    <td>{entry.contentType.displayName}</td>
                    <td>
                      <span className={`customer-entry-status ${entry.status.toLowerCase()}`}>
                        {readableStatus(entry.status)}
                      </span>
                    </td>
                    <td>v{entry.currentRevisionNumber}</td>
                    <td>{new Date(entry.updatedAt).toLocaleDateString()}</td>
                    <td>
                      <a className="customer-row-open" href={`/workspace/content/${entry.id}`}>
                        Open ↗
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="customer-empty-state">
            <span>✳</span>
            <h3>{entries.length ? 'No matching entries.' : 'A blank page is a good start.'}</h3>
            <p>
              {entries.length
                ? 'Try another search or filter.'
                : 'Create your first entry and start building a content library.'}
            </p>
            {!entries.length ? (
              <a href="/workspace/content/new">Create an entry ↗</a>
            ) : null}
          </div>
        )}
      </section>

      {entries.length === 50 ? (
        <p className="customer-list-limit">
          Showing the latest 50 entries. Use pagination when the workspace API exposes the next page.
        </p>
      ) : null}
    </div>
  );
}
