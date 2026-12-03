const navigation = [
  { label: 'Overview', marker: '◫', href: '/preview/workspace' },
  { label: 'Content', marker: '▤', href: '/preview/workspace/content', active: true },
  { label: 'Collections', marker: '▦', href: '#' },
  { label: 'Media library', marker: '▧', href: '#' },
  { label: 'Projects', marker: '◇', href: '#' },
  { label: 'Integrations', marker: '⌘', href: '#' },
  { label: 'Security', marker: '⌑', href: '/preview/workspace/security' },
];

const entries = [
  {
    title: 'Introducing the new product experience',
    type: 'Article',
    author: 'Maya Chen',
    updated: 'Today, 09:42',
    status: 'Published',
  },
  {
    title: 'A practical guide to getting started',
    type: 'Guide',
    author: 'Alex Morgan',
    updated: 'Today, 08:16',
    status: 'In review',
  },
  {
    title: 'Our approach to thoughtful design',
    type: 'Article',
    author: 'Maya Chen',
    updated: 'Yesterday',
    status: 'Draft',
  },
  {
    title: 'Frequently asked questions',
    type: 'Page',
    author: 'Jordan Lee',
    updated: 'Dec 01, 2026',
    status: 'Published',
  },
  {
    title: 'Customer stories: building better workflows',
    type: 'Article',
    author: 'Alex Morgan',
    updated: 'Nov 29, 2026',
    status: 'Changes requested',
  },
];

const contentTypes = [
  { name: 'Article', detail: 'Editorial stories and updates', count: '42 entries', icon: 'Aa' },
  { name: 'Page', detail: 'Core website pages', count: '18 entries', icon: '▤' },
  { name: 'Guide', detail: 'Long-form resources', count: '12 entries', icon: '▧' },
];

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

export default function ContentLibraryPreviewPage() {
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
          <Arrow />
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
            <strong>Content</strong>
          </div>
          <div className="topbar-actions">
            <span className="preview-pill">
              <i /> PREVIEW MODE
            </span>
            <span className="topbar-avatar">YO</span>
          </div>
        </header>

        <div className="workspace-content">
          <div className="preview-notice">
            <span className="notice-icon">i</span>
            <p>
              <strong>Design preview</strong> — All entries and metrics are synthetic sample data.
              No account, session, permission checks, or backend API is connected.
            </p>
          </div>

          <section className="welcome-row">
            <div>
              <p className="section-eyebrow">TENANT WORKSPACE / CONTENT</p>
              <h1>Content library</h1>
              <p className="welcome-copy">
                Create, organize, and review the content that powers your projects.
              </p>
            </div>
            <a className="content-preview-action" href="/preview/workspace/content/new">
              ＋ New entry · Preview only
            </a>
          </section>

          <section
            className="metric-grid content-library-metrics"
            aria-label="Sample content metrics"
          >
            <article className="metric-card">
              <div className="metric-topline">
                <span>All entries</span>
                <span className="metric-icon violet">▤</span>
              </div>
              <strong className="metric-value">72</strong>
              <span className="metric-detail">Across 3 content types</span>
            </article>
            <article className="metric-card">
              <div className="metric-topline">
                <span>Published</span>
                <span className="metric-icon green">✓</span>
              </div>
              <strong className="metric-value">48</strong>
              <span className="metric-detail">Available to delivery projects</span>
            </article>
            <article className="metric-card">
              <div className="metric-topline">
                <span>Needs review</span>
                <span className="metric-icon amber">◷</span>
              </div>
              <strong className="metric-value">08</strong>
              <span className="metric-detail">Waiting for an editorial decision</span>
            </article>
            <article className="metric-card">
              <div className="metric-topline">
                <span>Drafts</span>
                <span className="metric-icon blue">✎</span>
              </div>
              <strong className="metric-value">16</strong>
              <span className="metric-detail">Work in progress</span>
            </article>
          </section>

          <section className="panel content-library-panel">
            <div className="panel-heading">
              <div>
                <h2>Entries</h2>
                <p>Sample content across your workspace</p>
              </div>
              <span className="content-library-total">72 sample entries</span>
            </div>
            <div className="content-library-controls">
              <label className="content-search">
                <span aria-hidden="true">⌕</span>
                <input
                  type="search"
                  placeholder="Search entries"
                  aria-label="Search sample entries"
                />
              </label>
              <div className="content-filter-chips" aria-label="Sample filters">
                <span className="selected">All content</span>
                <span>Draft</span>
                <span>In review</span>
                <span>Published</span>
              </div>
            </div>
            <div className="content-table-wrap">
              <table className="content-table">
                <thead>
                  <tr>
                    <th>ENTRY</th>
                    <th>CONTENT TYPE</th>
                    <th>AUTHOR</th>
                    <th>LAST UPDATED</th>
                    <th>STATUS</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr key={entry.title}>
                      <td>
                        <div className="content-title-cell">
                          <span className="content-file-icon">▤</span>
                          <strong>{entry.title}</strong>
                        </div>
                      </td>
                      <td>{entry.type}</td>
                      <td>{entry.author}</td>
                      <td>{entry.updated}</td>
                      <td>
                        <span
                          className={
                            'content-status ' + entry.status.toLowerCase().replaceAll(' ', '-')
                          }
                        >
                          <i />
                          {entry.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="content-library-pagination">
              <span>Showing 5 of 72 sample entries</span>
              <span>Previous　 1　 2　 3　 Next</span>
            </div>
          </section>

          <section className="content-types-section">
            <div className="panel-heading">
              <div>
                <h2>Content types</h2>
                <p>Structured models used by your entries</p>
              </div>
              <span className="content-types-note">Schema builder · Preview only</span>
            </div>
            <div className="content-type-grid">
              {contentTypes.map((type) => (
                <article className="content-type-card" key={type.name}>
                  <span className="content-type-icon">{type.icon}</span>
                  <div>
                    <strong>{type.name}</strong>
                    <p>{type.detail}</p>
                    <small>{type.count}</small>
                  </div>
                  <span className="content-type-arrow">↗</span>
                </article>
              ))}
            </div>
          </section>

          <footer className="workspace-footer">
            <span>© 2026 KIVORA by ZiroCraft</span>
            <span>Independent by design.</span>
          </footer>
        </div>
      </section>
    </main>
  );
}
