import styles from './security.module.css';

const navigation = [
  { label: 'Overview', marker: '◫', href: '/preview/workspace' },
  { label: 'Content', marker: '▤', href: '/preview/workspace/content' },
  { label: 'Collections', marker: '▦', href: '#' },
  { label: 'Media library', marker: '▧', href: '#' },
  { label: 'Projects', marker: '◇', href: '#' },
  { label: 'Integrations', marker: '⌘', href: '#' },
  { label: 'Security', marker: '⌑', href: '/preview/workspace/security', active: true },
];

const checks = [
  {
    label: 'Password sign-in',
    detail: 'Available for this account',
    status: 'Configured',
    tone: 'ready',
  },
  {
    label: 'Passkey verification',
    detail: 'No passkey has been enrolled',
    status: 'Not enrolled',
    tone: 'pending',
  },
  {
    label: 'Recovery options',
    detail: 'Recovery workflow is not available yet',
    status: 'Not configured',
    tone: 'pending',
  },
];

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

export default function CustomerSecurityPreviewPage() {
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
            <strong>Security</strong>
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
              <strong>Design preview</strong> — This is a static interface concept using sample
              account data. No authentication, passkey enrollment, or recovery action is connected.
            </p>
          </div>

          <section className={styles.intro}>
            <p className="section-eyebrow">ACCOUNT / SECURITY</p>
            <h1>Security &amp; sign-in</h1>
            <p className="welcome-copy">
              Manage how you access KIVORA and review the protection available to your account.
            </p>
          </section>

          <section className={styles.summary} aria-label="Security overview">
            <div className={styles.summaryIcon}>⌑</div>
            <div>
              <span className={styles.overline}>ACCOUNT PROTECTION</span>
              <h2>Passkey verification is not set up</h2>
              <p>Add a passkey when secure enrollment becomes available for your account.</p>
            </div>
            <span className={styles.previewTag}>NOT CONNECTED</span>
          </section>

          <div className={styles.columns}>
            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <div>
                  <span className={styles.overline}>SIGN-IN METHODS</span>
                  <h2>Authentication</h2>
                  <p>Methods associated with this sample account.</p>
                </div>
                <span className={styles.sectionIcon}>◈</span>
              </div>
              <div className={styles.method}>
                <span className={styles.methodIcon}>•••</span>
                <div className={styles.methodCopy}>
                  <strong>Password</strong>
                  <span>Primary sign-in method</span>
                </div>
                <span className={styles.stateReady}>Configured</span>
              </div>
              <div className={styles.method}>
                <span className={styles.methodIcon}>⌑</span>
                <div className={styles.methodCopy}>
                  <strong>Passkey</strong>
                  <span>Biometric or device-based verification</span>
                </div>
                <span className={styles.statePending}>Not enrolled</span>
              </div>
              <div className={styles.method}>
                <span className={styles.methodIcon}>↺</span>
                <div className={styles.methodCopy}>
                  <strong>Account recovery</strong>
                  <span>Recovery process is not available yet</span>
                </div>
                <span className={styles.statePending}>Unavailable</span>
              </div>
              <div className={styles.note}>
                Passkeys use public-key cryptography. Your private key remains with your
                authenticator and is never stored by KIVORA.
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHeading}>
                <div>
                  <span className={styles.overline}>SECURITY CHECKLIST</span>
                  <h2>Account status</h2>
                  <p>Illustrative status only — not live account health.</p>
                </div>
              </div>
              <div className={styles.checkList}>
                {checks.map((check) => (
                  <div className={styles.checkRow} key={check.label}>
                    <span
                      className={
                        check.tone === 'ready'
                          ? styles.checkReady
                          : styles.checkPending
                      }
                    >
                      {check.tone === 'ready' ? '✓' : '–'}
                    </span>
                    <div>
                      <strong>{check.label}</strong>
                      <span>{check.detail}</span>
                    </div>
                    <small
                      className={
                        check.tone === 'ready'
                          ? styles.stateReady
                          : styles.statePending
                      }
                    >
                      {check.status}
                    </small>
                  </div>
                ))}
              </div>
              <div className={styles.recoveryNotice}>
                <strong>Recovery is intentionally unavailable in this preview.</strong>
                <p>
                  Credential loss must use a separately governed recovery process. Password-only
                  shortcuts will not be offered as a replacement for MFA recovery.
                </p>
              </div>
            </section>
          </div>

          <p className={styles.disclaimer}>
            Preview only · No real passkey is registered and no security setting can be changed
            here.
          </p>
        </div>
      </section>
    </main>
  );
}
