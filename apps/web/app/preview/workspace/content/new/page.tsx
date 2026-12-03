export default function ContentEntryEditorPreviewPage() {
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
          <a className="workspace-nav-link" href="/preview/workspace">
            <span className="nav-marker" aria-hidden="true">
              ◫
            </span>
            <span>Overview</span>
          </a>
          <a
            className="workspace-nav-link active"
            href="/preview/workspace/content"
            aria-current="page"
          >
            <span className="nav-marker" aria-hidden="true">
              ▤
            </span>
            <span>Content</span>
          </a>
          <a className="workspace-nav-link" href="#">
            <span className="nav-marker" aria-hidden="true">
              ▦
            </span>
            <span>Collections</span>
          </a>
          <a className="workspace-nav-link" href="#">
            <span className="nav-marker" aria-hidden="true">
              ▧
            </span>
            <span>Media library</span>
          </a>
          <a className="workspace-nav-link" href="#">
            <span className="nav-marker" aria-hidden="true">
              ◇
            </span>
            <span>Projects</span>
          </a>
          <a className="workspace-nav-link" href="#">
            <span className="nav-marker" aria-hidden="true">
              ⌘
            </span>
            <span>Integrations</span>
          </a>
          <a className="workspace-nav-link" href="/preview/workspace/security">
            <span className="nav-marker" aria-hidden="true">
              ⌑
            </span>
            <span>Security</span>
          </a>
        </nav>
        <div className="sidebar-spacer" />
        <div className="sidebar-help">
          <span className="help-icon">?</span>
          <div>
            <strong>Need a hand?</strong>
            <small>Explore the help center</small>
          </div>
        </div>
        <div className="workspace-user">
          <span className="user-avatar">YO</span>
          <span className="user-copy">
            <strong>Workspace Owner</strong>
            <small>owner@example.test</small>
          </span>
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

        <div className="workspace-content">
          <div className="preview-notice">
            <span className="notice-icon">i</span>
            <p>
              <strong>Design preview</strong> — Sample content only. Fields are read-only and no
              draft or publishing action is connected.
            </p>
          </div>

          <section className="welcome-row">
            <div>
              <p className="section-eyebrow">CONTENT / EDITOR</p>
              <h1>Create an entry</h1>
              <p className="welcome-copy">Shape a clear story for your website.</p>
            </div>
            <a className="content-preview-action" href="/preview/workspace/content">
              ← Back to library
            </a>
          </section>

          <div className="workspace-lower">
            <section className="panel content-panel">
              <div className="panel-heading">
                <div>
                  <h2>Entry content</h2>
                  <p>Article · Sample content</p>
                </div>
                <span className="content-status draft">Draft</span>
              </div>
              <div className="content-library-controls">
                <label className="content-search">
                  <span aria-hidden="true">T</span>
                  <input
                    readOnly
                    value="A more thoughtful way to manage content"
                    aria-label="Title"
                  />
                </label>
                <label className="content-search">
                  <span aria-hidden="true">/</span>
                  <input
                    readOnly
                    value="a-more-thoughtful-way-to-manage-content"
                    aria-label="URL slug"
                  />
                </label>
              </div>
              <div className="panel-heading">
                <div>
                  <h2>Excerpt</h2>
                  <p>Short summary for cards and search results</p>
                </div>
              </div>
              <div className="note">
                A practical look at how a structured content workflow helps teams publish with
                clarity and confidence.
              </div>
              <div className="panel-heading">
                <div>
                  <h2>Body</h2>
                  <p>Rich text · Preview</p>
                </div>
              </div>
              <div className="note">
                <h2>Make room for better stories.</h2>
                <p>
                  Great content starts with a clear structure. Give every page and article a
                  purpose, keep the details consistent, and make updates without losing context.
                </p>
                <h3>Built around your workflow</h3>
                <p>
                  Separate the story from its presentation. Editors can focus on the message while
                  each project consumes the fields it needs.
                </p>
              </div>
              <p className="content-library-total">Draft changes are not saved in this preview.</p>
            </section>

            <aside className="panel activity-panel">
              <div className="panel-heading">
                <div>
                  <h2>Publishing</h2>
                  <p>Workflow status</p>
                </div>
              </div>
              <div className="quick-action">
                <span className="quick-icon violet">◷</span>
                <span>
                  <strong>Unpublished</strong>
                  <small>Private draft · Not scheduled</small>
                </span>
              </div>
              <div className="panel-heading">
                <div>
                  <h2>Entry details</h2>
                  <p>Content metadata</p>
                </div>
              </div>
              <div className="quick-action">
                <span className="quick-icon blue">Aa</span>
                <span>
                  <strong>Article</strong>
                  <small>Content type</small>
                </span>
              </div>
              <div className="quick-action">
                <span className="quick-icon violet">YO</span>
                <span>
                  <strong>Workspace Owner</strong>
                  <small>Author · Editorial collection</small>
                </span>
              </div>
              <div className="panel-heading">
                <div>
                  <h2>Search appearance</h2>
                  <p>SEO metadata · Sample</p>
                </div>
              </div>
              <p className="welcome-copy">A more thoughtful way to manage content</p>
              <p className="content-library-total">
                A practical guide to a clearer content workflow.
              </p>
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
