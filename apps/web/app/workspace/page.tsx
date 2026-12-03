'use client';

import { useEffect, useState } from 'react';
import { useCustomerWorkspace } from '../../components/customer-workspace-provider';
import { listContentEntries, listContentTypes } from '../../lib/content-api';
import type { ContentEntry } from '../../lib/content-types';

interface WorkspaceSummary {
  totalEntries: number;
  drafts: number;
  inReview: number;
  contentTypes: number;
}

function entryTitle(entry: ContentEntry): string {
  const title = entry.revisions[0]?.content.title;
  return typeof title === 'string' && title.trim() ? title : entry.slug;
}

function statusLabel(status: string): string {
  return status.replaceAll('_', ' ').toLowerCase();
}

export default function CustomerWorkspaceHomePage() {
  const { organization, session } = useCustomerWorkspace();
  const [summary, setSummary] = useState<WorkspaceSummary | null>(null);
  const [recentEntries, setRecentEntries] = useState<ContentEntry[]>([]);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    Promise.all([
      listContentEntries({ pageSize: 1 }),
      listContentEntries({ status: 'DRAFT', pageSize: 1 }),
      listContentEntries({ status: 'IN_REVIEW', pageSize: 1 }),
      listContentTypes(),
      listContentEntries({ pageSize: 5 }),
    ])
      .then(([all, drafts, inReview, types, recent]) => {
        if (!active) return;
        setSummary({
          totalEntries: all.total,
          drafts: drafts.total,
          inReview: inReview.total,
          contentTypes: types.length,
        });
        setRecentEntries(recent.items);
      })
      .catch(() => {
        if (active) setError('Workspace metrics could not be loaded.');
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="customer-page-stack">
      <section className="customer-page-heading">
        <div>
          <p className="customer-eyebrow">OVERVIEW / {organization.slug.toUpperCase()}</p>
          <h1>Good to have you back.</h1>
          <p>Here is what is happening across your content workspace.</p>
        </div>
        <a className="customer-primary-link" href="/workspace/content/new">
          Create entry <span>↗</span>
        </a>
      </section>

      <section className="customer-welcome-strip">
        <div>
          <span>YOUR WORKSPACE</span>
          <h2>{organization.displayName}</h2>
          <p>
            Signed in as <strong>{session.role}</strong>. Your content and revisions stay scoped to
            this organization.
          </p>
        </div>
        <span className="customer-welcome-mark">K.</span>
      </section>

      <section className="customer-metric-grid" aria-label="Content summary">
        <article className="customer-metric-card">
          <span>All entries</span>
          <strong>{summary?.totalEntries ?? '—'}</strong>
          <small>Across your workspace</small>
        </article>
        <article className="customer-metric-card">
          <span>Drafts</span>
          <strong>{summary?.drafts ?? '—'}</strong>
          <small>Still being prepared</small>
        </article>
        <article className="customer-metric-card">
          <span>In review</span>
          <strong>{summary?.inReview ?? '—'}</strong>
          <small>Waiting for an editor</small>
        </article>
        <article className="customer-metric-card">
          <span>Content types</span>
          <strong>{summary?.contentTypes ?? '—'}</strong>
          <small>Reusable content models</small>
        </article>
      </section>

      {error ? <p className="customer-inline-error" role="alert">{error}</p> : null}

      <section className="customer-panel">
        <div className="customer-panel-heading">
          <div>
            <p className="customer-eyebrow">RECENT ACTIVITY</p>
            <h2>Recently updated</h2>
          </div>
          <a href="/workspace/content">View content library ↗</a>
        </div>
        {recentEntries.length ? (
          <div className="customer-recent-list">
            {recentEntries.map((entry) => (
              <a
                className="customer-recent-item"
                href={`/workspace/content/${entry.id}`}
                key={entry.id}
              >
                <span className="customer-recent-icon">Aa</span>
                <span className="customer-recent-copy">
                  <strong>{entryTitle(entry)}</strong>
                  <small>{entry.contentType.displayName} · /{entry.slug}</small>
                </span>
                <span className={`customer-entry-status ${entry.status.toLowerCase()}`}>
                  {statusLabel(entry.status)}
                </span>
                <time dateTime={entry.updatedAt}>
                  {new Date(entry.updatedAt).toLocaleDateString()}
                </time>
              </a>
            ))}
          </div>
        ) : (
          <div className="customer-empty-state">
            <span>✳</span>
            <h3>Your content starts here.</h3>
            <p>Create your first entry and build a reusable content library.</p>
            <a href="/workspace/content/new">Create your first entry ↗</a>
          </div>
        )}
      </section>
    </div>
  );
}
