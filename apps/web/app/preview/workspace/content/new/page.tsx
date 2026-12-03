'use client';

import { useMemo, useState } from 'react';

const navigation = [
  { label: 'Overview', marker: '◫', href: '/preview/workspace' },
  {
    label: 'Content',
    marker: '▤',
    href: '/preview/workspace/content',
    active: true,
  },
  { label: 'Collections', marker: '▦', href: '#' },
  { label: 'Media library', marker: '▧', href: '#' },
  { label: 'Projects', marker: '◇', href: '#' },
  { label: 'Integrations', marker: '⌘', href: '#' },
  { label: 'Security', marker: '⌑', href: '/preview/workspace/security' },
];

export default function ContentEntryEditorPreviewPage() {
  const [title, setTitle] = useState('A thoughtful approach to better content');
  const [slug, setSlug] = useState('a-thoughtful-approach-to-better-content');
  const [excerpt, setExcerpt] = useState(
    'A short introduction that helps readers understand what this story is about.',
  );
  const [body, setBody] = useState(
    'A thoughtful digital experience starts with clear content and a story worth sharing. Use this space to shape the message, add useful context, and give readers a clear next step.',
  );
  const [seoTitle, setSeoTitle] = useState('A thoughtful approach to better content');
  const [seoDescription, setSeoDescription] = useState(
    'Explore a practical approach to creating clear, useful digital content.',
  );
  const [showSeoFields, setShowSeoFields] = useState(false);
  const wordCount = useMemo(
    () => body.trim().split(/\s+/).filter(Boolean).length,
    [body],
  );

  return (
    <main className="workspace-preview">
      <aside className="workspace-sidebar">
        <a className="workspace-brand" href="/" aria-label="KIVORA home">
          <span className="brand-symbol">K</span>
          <span>KIVORA</span>
        </a>
        <div className="workspace-switcher">
          <span className="workspace-avatar">Z</span>
          <span className="workspace-switcher-copy">
            <strong>ZiroCraft Studio</strong>
            <small>Sample workspace</small>
          </span>
          <span className="switcher-chevron">⌄</span>
        </div>
        <p className="sidebar-label">WORKSPACE</p>
        <nav className="workspace-nav" aria-label="Workspace navigation">
          {navigation.map((item) => (
            <a
              className={item.active ? 'workspace-nav-link active' : 'workspace-nav-link'}
              href={item.href}
              key={item.label}
              aria-current={item.active ? 'page' : undefined}
            >
              <span className="nav-marker" aria-hidden="true">
                {item.marker}
              </span>
              <span>{item.label}</span>
              {item.label === 'Content' ? <span className="nav-count">24</span> : null}
            </a>
          ))}
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-help">
          <span className="help-icon">?</span>
          <div>
            <strong>Need a hand?</strong>
            <small>Explore the help center</small>
          </div>
          <span aria-hidden="true">↗</span>
        </div>
        <div className="workspace-user">
          <span className="user-avatar">YO</span>
          <span className="user-copy">
            <strong>Workspace Owner</strong>
            <small>owner@example.test</small>
          </span>
          <span className="switcher-chevron">···</span>
        </div>
      </aside>

      <section className="workspace-main">
        <header className="workspace-topbar">
          <div className="breadcrumbs">
            <a href="/preview/workspace">Workspace</a>
            <span>/</span>
            <a href="/preview/workspace/content">Content</a>
            <span>/</span>
            <strong>New entry</strong>
          </div>
          <div className="topbar-actions">
            <span className="preview-pill">
              <i /> PREVIEW MODE
            </span>
            <span className="topbar-avatar">YO</span>
          </div>
        </header>

        <div className="workspace-content editor-workspace">
          <div className="preview-notice">
            <span className="notice-icon">i</span>
            <p>
              <strong>Interactive design preview</strong> — Edit sample fields to explore the
              authoring layout. Changes stay in this page only; no API, account, or database is
              connected.
            </p>
          </div>

          <div className="editor-heading">
            <div>
              <p className="section-eyebrow">CONTENT / ARTICLE</p>
              <h1>Create an entry</h1>
              <p className="welcome-copy">
                Shape your story, review its details, then prepare it for publishing.
              </p>
            </div>
            <a className="editor-back-link" href="/preview/workspace/content">
              ← Back to library
            </a>
          </div>

          <div className="editor-status-row">
            <span className="editor-draft-indicator">
              <i /> Unsaved preview changes
            </span>
            <span className="editor-last-saved">Sample workspace · Article schema v1</span>
          </div>

          <div className="editor-layout">
            <section className="editor-main-column">
              <article className="panel editor-panel">
                <div className="editor-panel-heading">
                  <div>
                    <h2>Entry details</h2>
                    <p>Start with a clear title and a readable URL.</p>
                  </div>
                  <span className="editor-type-badge">Aa Article</span>
                </div>

                <label className="editor-field">
                  <span>
                    Title <i>Required</i>
                  </span>
                  <input
                    value={title}
                    onChange={(event) => setTitle(event.target.value)}
                    maxLength={160}
                    placeholder="Give your entry a title"
                  />
                  <small>{title.length}/160 characters</small>
                </label>

                <label className="editor-field">
                  <span>URL slug</span>
                  <div className="editor-slug-input">
                    <span>/articles/</span>
                    <input
                      value={slug}
                      onChange={(event) => setSlug(event.target.value)}
                      maxLength={128}
                      placeholder="your-entry-slug"
                    />
                  </div>
                  <small>Lowercase words separated by hyphens.</small>
                </label>

                <label className="editor-field">
                  <span>Excerpt</span>
                  <textarea
                    value={excerpt}
                    onChange={(event) => setExcerpt(event.target.value)}
                    rows={3}
                    maxLength={1000}
                    placeholder="Write a short introduction"
                  />
                  <small>{excerpt.length}/1000 characters</small>
                </label>

                <div className="editor-field">
                  <div className="editor-field-label">
                    <span>Body</span>
                    <span className="editor-toolbar-hint">Text-only preview editor</span>
                  </div>
                  <div className="editor-toolbar" aria-label="Illustrative editor toolbar">
                    <button type="button" disabled aria-label="Bold">
                      B
                    </button>
                    <button type="button" disabled aria-label="Italic">
                      <em>I</em>
                    </button>
                    <button type="button" disabled aria-label="Heading">
                      H
                    </button>
                    <span />
                    <button type="button" disabled aria-label="Bulleted list">
                      ☷
                    </button>
                    <button type="button" disabled aria-label="Link">
                      ↗
                    </button>
                    <small>Formatting tools are not connected</small>
                  </div>
                  <textarea
                    className="editor-body-input"
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    rows={12}
                    placeholder="Start writing your content..."
                  />
                  <div className="editor-body-footer">
                    <span>{wordCount} words</span>
                    <span>{body.length.toLocaleString()} characters</span>
                  </div>
                </div>
              </article>

              <article className="panel editor-panel editor-seo-panel">
                <div className="editor-panel-heading">
                  <div>
                    <h2>Search appearance</h2>
                    <p>Control how this entry may appear in search results.</p>
                  </div>
                  <button
                    className="editor-text-button"
                    type="button"
                    onClick={() => setShowSeoFields((visible) => !visible)}
                  >
                    {showSeoFields ? 'Collapse' : 'Edit SEO'}
                  </button>
                </div>
                {showSeoFields ? (
                  <>
                    <label className="editor-field">
                      <span>SEO title</span>
                      <input
                        value={seoTitle}
                        onChange={(event) => setSeoTitle(event.target.value)}
                        maxLength={70}
                      />
                      <small>{seoTitle.length}/70 characters</small>
                    </label>
                    <label className="editor-field">
                      <span>Meta description</span>
                      <textarea
                        value={seoDescription}
                        onChange={(event) => setSeoDescription(event.target.value)}
                        rows={3}
                        maxLength={160}
                      />
                      <small>{seoDescription.length}/160 characters</small>
                    </label>
                  </>
                ) : (
                  <div className="editor-seo-summary">
                    <strong>{seoTitle || 'Add a search title'}</strong>
                    <p>{seoDescription || 'Add a short description for search results.'}</p>
                  </div>
                )}
              </article>
            </section>

            <aside className="editor-side-column">
              <article className="panel editor-panel">
                <div className="editor-panel-heading">
                  <div>
                    <h2>Publishing</h2>
                    <p>Manage the editorial state.</p>
                  </div>
                </div>
                <div className="editor-publishing-state">
                  <span className="content-status draft">
                    <i /> Draft
                  </span>
                  <p>This entry is not visible to public delivery.</p>
                </div>
                <div className="editor-side-divider" />
                <div className="editor-side-row">
                  <span>Content type</span>
                  <strong>Article</strong>
                </div>
                <div className="editor-side-row">
                  <span>Author</span>
                  <strong>Workspace Owner</strong>
                </div>
                <div className="editor-side-row">
                  <span>Revision</span>
                  <strong>New · 0</strong>
                </div>
                <button className="editor-disabled-action" type="button" disabled>
                  Save draft unavailable
                </button>
                <button className="editor-disabled-secondary" type="button" disabled>
                  Publish unavailable
                </button>
                <small className="editor-action-note">
                  Saving, review, and publishing require the authenticated API.
                </small>
              </article>

              <article className="panel editor-panel">
                <div className="editor-panel-heading">
                  <div>
                    <h2>Preview</h2>
                    <p>Live sample rendering</p>
                  </div>
                  <span className="editor-preview-dot" />
                </div>
                <div className="editor-rendered-preview">
                  <span>ARTICLE · SAMPLE</span>
                  <h3>{title || 'Your entry title'}</h3>
                  <p>{excerpt || 'Your introduction will appear here.'}</p>
                  <div>{body || 'Your article body will appear here.'}</div>
                  <small>/articles/{slug || 'your-entry-slug'}</small>
                </div>
              </article>
            </aside>
          </div>

          <footer className="workspace-footer">
            <span>© 2026 KIVORA by ZiroCraft</span>
            <span>Independent by design.</span>
          </footer>
        </div>
      </section>
    </main>
  );
}
