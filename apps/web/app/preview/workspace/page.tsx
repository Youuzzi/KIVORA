const navigation = [
  { label: 'Overview', active: true, marker: '◫', href: '/preview/workspace' },
  { label: 'Content', marker: '▤', href: '/preview/workspace/content' },
  { label: 'Collections', marker: '▦', href: '#' },
  { label: 'Media library', marker: '▧', href: '#' },
  { label: 'Projects', marker: '◇', href: '#' },
  { label: 'Integrations', marker: '⌘', href: '#' },
  { label: 'Security', marker: '⌑', href: '/preview/workspace/security' },
];

const metrics = [
  { label: 'Published content', value: '128', detail: '+12 this month', tone: 'violet' },
  { label: 'Drafts in progress', value: '24', detail: '8 need review', tone: 'blue' },
  { label: 'Media assets', value: '846', detail: 'Across 3 projects', tone: 'amber' },
  { label: 'Active projects', value: '03', detail: 'All sample data', tone: 'green' },
];

const contentItems = [
  {
    title: 'Introducing the new product experience',
    type: 'Article',
    updated: 'Today, 09:42',
    status: 'Published',
  },
  {
    title: 'A practical guide to getting started',
    type: 'Guide',
    updated: 'Today, 08:16',
    status: 'In review',
  },
  {
    title: 'Our approach to thoughtful design',
    type: 'Article',
    updated: 'Yesterday',
    status: 'Draft',
  },
  {
    title: 'Frequently asked questions',
    type: 'Page',
    updated: 'Dec 01, 2026',
    status: 'Published',
  },
];

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

export default function WorkspacePreviewPage() {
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
            <span>Workspace</span>
            <span>/</span>
            <strong>Overview</strong>
          </div>
          <div className="topbar-actions">
            <span className="preview-pill">
              <i /> PREVIEW MODE
            </span>
            <button className="icon-button" type="button" aria-label="Notifications">
              ♧
            </button>
            <span className="topbar-avatar">YO</span>
          </div>
        </header>
        <div className="workspace-content">
          <div className="preview-notice">
            <span className="notice-icon">i</span>
            <p>
              <strong>Design preview</strong> — This screen uses sample data only. No account,
              session, or backend API is connected.
            </p>
          </div>
          <section className="welcome-row">
            <div>
              <p className="section-eyebrow">YOUR WORKSPACE, AT A GLANCE</p>
              <h1>
                Your content workspace <span>✳</span>
              </h1>
              <p className="welcome-copy">Here’s what’s happening across your content workspace.</p>
            </div>
            <button className="primary-button" type="button">
              <span>＋</span> Create content
            </button>
          </section>
          <section className="metric-grid" aria-label="Workspace metrics">
            {metrics.map((metric) => (
              <article className="metric-card" key={metric.label}>
                <div className="metric-topline">
                  <span>{metric.label}</span>
                  <span className={'metric-icon ' + metric.tone}>◈</span>
                </div>
                <strong className="metric-value">{metric.value}</strong>
                <span className="metric-detail">{metric.detail}</span>
              </article>
            ))}
          </section>
          <section className="workspace-lower">
            <article className="panel content-panel">
              <div className="panel-heading">
                <div>
                  <h2>Recently updated</h2>
                  <p>Your latest content activity</p>
                </div>
                <a href="#">
                  View all <Arrow />
                </a>
              </div>
              <div className="content-table-wrap">
                <table className="content-table">
                  <thead>
                    <tr>
                      <th>CONTENT</th>
                      <th>TYPE</th>
                      <th>LAST UPDATED</th>
                      <th>STATUS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {contentItems.map((item) => (
                      <tr key={item.title}>
                        <td>
                          <div className="content-title-cell">
                            <span className="content-file-icon">▤</span>
                            <strong>{item.title}</strong>
                          </div>
                        </td>
                        <td>{item.type}</td>
                        <td>{item.updated}</td>
                        <td>
                          <span
                            className={
                              'content-status ' + item.status.toLowerCase().replace(' ', '-')
                            }
                          >
                            <i />
                            {item.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </article>
            <aside className="panel activity-panel">
              <div className="panel-heading">
                <div>
                  <h2>Quick actions</h2>
                  <p>Pick up where you left off</p>
                </div>
              </div>
              <a className="quick-action" href="#">
                <span className="quick-icon violet">＋</span>
                <span>
                  <strong>New content</strong>
                  <small>Start with a blank entry</small>
                </span>
                <Arrow />
              </a>
              <a className="quick-action" href="#">
                <span className="quick-icon blue">▦</span>
                <span>
                  <strong>Manage collections</strong>
                  <small>Organize your content types</small>
                </span>
                <Arrow />
              </a>
              <a className="quick-action" href="#">
                <span className="quick-icon amber">▧</span>
                <span>
                  <strong>Upload media</strong>
                  <small>Add images and files</small>
                </span>
                <Arrow />
              </a>
              <div className="activity-divider" />
              <div className="plan-card">
                <div className="plan-top">
                  <span>WORKSPACE PLAN</span>
                  <span className="plan-tag">PREVIEW</span>
                </div>
                <strong>Build something great.</strong>
                <p>Plan and usage details will appear here when billing is connected.</p>
                <a href="#">
                  Explore settings <Arrow />
                </a>
              </div>
            </aside>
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
