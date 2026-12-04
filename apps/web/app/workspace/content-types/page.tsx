'use client';

import { useEffect, useState } from 'react';
import { useCustomerWorkspace } from '../../../components/customer-workspace-provider';
import { listContentTypes } from '../../../lib/content-api';
import type { ContentType } from '../../../lib/content-types';

export default function CustomerContentTypesPage() {
  const { session } = useCustomerWorkspace();
  const canManageTypes = session.role !== 'AUTHOR';
  const [types, setTypes] = useState<ContentType[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    listContentTypes()
      .then((result) => {
        if (active) setTypes(result);
      })
      .catch(() => {
        if (active) setError('Content models could not be loaded.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  return (
    <div className="customer-page-stack">
      <section className="customer-page-heading">
        <div>
          <p className="customer-eyebrow">CONTENT / MODELS</p>
          <h1>Content types.</h1>
          <p>Reusable structures that define the fields available to your content entries.</p>
        </div>
        {canManageTypes ? (
          <a className="customer-primary-link" href="/workspace/content-types/new">Create content type ↗</a>
        ) : null}
      </section>

      {error ? <p className="customer-inline-error" role="alert">{error}</p> : null}

      <section className="customer-panel">
        <div className="customer-panel-heading">
          <div><p className="customer-eyebrow">YOUR CONTENT MODELS</p><h2>{types.length} models</h2></div>
          <a href="/workspace/content">Back to entries ↗</a>
        </div>

        {loading ? (
          <div className="customer-list-loading">Loading content types…</div>
        ) : types.length ? (
          <div className="customer-type-list">
            {types.map((type) => (
              <article className="customer-type-card" key={type.id}>
                <span className="customer-type-card-icon">Aa</span>
                <div className="customer-type-card-copy">
                  <strong>{type.displayName}</strong>
                  <small>{type.description || 'No description provided'}</small>
                  <code>{type.key}</code>
                </div>
                <span className={`customer-entry-status ${type.status === 'ACTIVE' ? 'published' : 'archived'}`}>
                  {type.status.toLowerCase()}
                </span>
                <span className="customer-type-field-count">{type.fieldSchema.fields.length} fields · v{type.schemaVersion}</span>
              </article>
            ))}
          </div>
        ) : (
          <div className="customer-empty-state">
            <span>✳</span>
            <h3>No content models yet.</h3>
            <p>Create your first content type to shape your workspace content.</p>
            {canManageTypes ? <a href="/workspace/content-types/new">Create a content type ↗</a> : null}
          </div>
        )}
      </section>
    </div>
  );
}
