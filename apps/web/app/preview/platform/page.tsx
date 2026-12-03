import styles from './platform.module.css';

const metrics = [
  { label: 'Active tenants', value: '1,284', detail: '+38 this month', tone: 'violet' },
  { label: 'Pending reviews', value: '12', detail: 'Across platform operations', tone: 'amber' },
  { label: 'Open support grants', value: '04', detail: 'Time-limited and scoped', tone: 'blue' },
  { label: 'Security alerts', value: '02', detail: 'Require triage', tone: 'rose' },
];

const tenants = [
  {
    name: 'Northstar Commerce',
    plan: 'Growth',
    status: 'Active',
    updated: '4 min ago',
    initials: 'NC',
  },
  {
    name: 'Atelier Supply Co.',
    plan: 'Starter',
    status: 'Active',
    updated: '21 min ago',
    initials: 'AS',
  },
  {
    name: 'Fieldwork Studio',
    plan: 'Scale',
    status: 'Review',
    updated: '1 hour ago',
    initials: 'FS',
  },
  {
    name: 'Harbor & Pine',
    plan: 'Growth',
    status: 'Active',
    updated: '3 hours ago',
    initials: 'HP',
  },
];

const events = [
  {
    title: 'Support grant approval requested',
    detail: 'Case SUP-2048 · Awaiting independent reviewer',
    time: '09:42',
    tone: 'amber',
  },
  {
    title: 'New tenant workspace provisioned',
    detail: 'Northstar Commerce · Lifecycle event',
    time: '09:18',
    tone: 'violet',
  },
  {
    title: 'WebAuthn credential revoked',
    detail: 'Staff identity · Security audit event',
    time: '08:56',
    tone: 'rose',
  },
];

const navigation = [
  { label: 'Overview', marker: '◫', active: true },
  { label: 'Tenants', marker: '▦' },
  { label: 'Staff & roles', marker: '♙' },
  { label: 'Support grants', marker: '◇', count: '4' },
  { label: 'Billing', marker: '▤' },
  { label: 'Security', marker: '⬡', count: '2' },
  { label: 'Audit log', marker: '≋' },
];

export default function PlatformPreviewPage() {
  return (
    <main className={styles.shell}>
      <aside className={styles.sidebar}>
        <a className={styles.brand} href="/" aria-label="KIVORA home">
          <span className={styles.brandMark}>K</span>
          <span>KIVORA</span>
          <small>PLATFORM</small>
        </a>

        <div className={styles.context}>
          <span className={styles.contextMark}>Z</span>
          <span>
            <strong>ZiroCraft</strong>
            <small>Platform operations</small>
          </span>
          <span className={styles.chevron}>⌄</span>
        </div>

        <p className={styles.navLabel}>PLATFORM</p>
        <nav className={styles.nav} aria-label="Platform navigation">
          {navigation.map((item) => (
            <div
              className={item.active ? styles.activeLink : styles.link}
              key={item.label}
              aria-current={item.active ? 'page' : undefined}
            >
              <span className={styles.navMarker} aria-hidden="true">
                {item.marker}
              </span>
              <span>{item.label}</span>
              {item.count ? <span className={styles.count}>{item.count}</span> : null}
            </div>
          ))}
        </nav>

        <div className={styles.sidebarFoot}>
          <span className={styles.avatar}>ZO</span>
          <span>
            <strong>Platform operator</strong>
            <small>Sample identity</small>
          </span>
          <span className={styles.chevron}>···</span>
        </div>
      </aside>

      <section className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.crumb}>
            Platform <span>/</span> <strong>Overview</strong>
          </div>
          <div className={styles.topActions}>
            <span className={styles.previewTag}>
              <i /> PREVIEW MODE
            </span>
            <span className={styles.iconButton} aria-hidden="true">
              ♧
            </span>
            <span className={styles.topAvatar}>ZO</span>
          </div>
        </header>

        <div className={styles.content}>
          <div className={styles.notice}>
            <span>i</span>
            <p>
              <strong>Design preview</strong> — All records and activity below are illustrative
              sample data. No staff session, platform API, or live tenant information is connected.
            </p>
          </div>

          <div className={styles.heading}>
            <div>
              <p className={styles.eyebrow}>PLATFORM OPERATIONS</p>
              <h1>Good morning, team.</h1>
              <p>Here’s the current platform snapshot and work that needs attention.</p>
            </div>
            <span className={styles.secondaryButton}>Download report ↓</span>
          </div>

          <section className={styles.metrics} aria-label="Platform summary">
            {metrics.map((item) => (
              <article className={styles.metric} key={item.label}>
                <div>
                  <span>{item.label}</span>
                  <span className={styles[item.tone]}>◈</span>
                </div>
                <strong>{item.value}</strong>
                <small>{item.detail}</small>
              </article>
            ))}
          </section>

          <div className={styles.grid}>
            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>Tenant activity</h2>
                  <p>Recent tenant lifecycle activity</p>
                </div>
                <span className={styles.panelLink}>View tenants ↗</span>
              </div>
              <div className={styles.tableWrap}>
                <table>
                  <thead>
                    <tr>
                      <th>TENANT</th>
                      <th>PLAN</th>
                      <th>STATUS</th>
                      <th>LAST ACTIVITY</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tenants.map((tenant) => (
                      <tr key={tenant.name}>
                        <td>
                          <span className={styles.tenant}>
                            <i>{tenant.initials}</i>
                            <strong>{tenant.name}</strong>
                          </span>
                        </td>
                        <td>{tenant.plan}</td>
                        <td>
                          <span
                            className={
                              tenant.status === 'Active' ? styles.statusActive : styles.statusReview
                            }
                          >
                            <i />
                            {tenant.status}
                          </span>
                        </td>
                        <td>{tenant.updated}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>Needs attention</h2>
                  <p>Prioritized operational signals</p>
                </div>
                <span className={styles.liveLabel}>SAMPLE</span>
              </div>
              <div className={styles.attention}>
                <span className={styles.attentionIcon}>◇</span>
                <div>
                  <strong>Support grant review</strong>
                  <p>One request needs an independent approval before access can be activated.</p>
                  <small>SUP-2048 · Approval workflow</small>
                </div>
              </div>
              <div className={styles.attention}>
                <span className={styles.securityIcon}>⬡</span>
                <div>
                  <strong>Security alerts to triage</strong>
                  <p>Two illustrative alerts are awaiting review in the security queue.</p>
                  <small>SECURITY · Incident workflow</small>
                </div>
              </div>
              <div className={styles.attention}>
                <span className={styles.billingIcon}>▤</span>
                <div>
                  <strong>Billing reconciliation</strong>
                  <p>Monthly invoice reconciliation is shown as a future platform operation.</p>
                  <small>BILLING · Planned capability</small>
                </div>
              </div>
            </section>

            <section className={styles.panel}>
              <div className={styles.panelHead}>
                <div>
                  <h2>Recent platform events</h2>
                  <p>Auditable activity across platform domains</p>
                </div>
                <span className={styles.panelLink}>Audit log ↗</span>
              </div>
              <div className={styles.events}>
                {events.map((event) => (
                  <article className={styles.event} key={event.title}>
                    <span className={styles[event.tone + 'Dot']} />
                    <div>
                      <strong>{event.title}</strong>
                      <p>{event.detail}</p>
                    </div>
                    <time>{event.time}</time>
                  </article>
                ))}
              </div>
            </section>

            <section className={styles.bootstrapPanel} aria-labelledby="bootstrap-heading">
              <div className={styles.panelHead}>
                <div>
                  <h2 id="bootstrap-heading">Trust-root bootstrap & recovery</h2>
                  <p>Security policy overview · informational preview only</p>
                </div>
                <span className={styles.bootstrapTag}>OUT-OF-BAND ONLY</span>
              </div>
              <div className={styles.bootstrapGrid}>
                <article>
                  <span className={styles.bootstrapNumber}>01</span>
                  <div>
                    <strong>Independent identity proofing</strong>
                    <p>
                      Government identity evidence and supervised presence checks, reviewed by two
                      independent people.
                    </p>
                  </div>
                </article>
                <article>
                  <span className={styles.bootstrapNumber}>02</span>
                  <div>
                    <strong>Verified WebAuthn registration</strong>
                    <p>
                      Configured platform origin, mandatory user verification, candidate-bound and
                      one-time challenge.
                    </p>
                  </div>
                </article>
                <article>
                  <span className={styles.bootstrapNumber}>03</span>
                  <div>
                    <strong>Atomic trust-root establishment</strong>
                    <p>
                      Credential, first owner assignment, audit evidence, and completed state commit
                      together or roll back.
                    </p>
                  </div>
                </article>
                <article>
                  <span className={styles.bootstrapNumber}>04</span>
                  <div>
                    <strong>Recovery custody outside KIVORA</strong>
                    <p>
                      Recovery material remains outside the app and database, protected by a 2-of-3
                      custodian quorum.
                    </p>
                  </div>
                </article>
              </div>
              <div
                className={styles.bootstrapImplementation}
                aria-label="Bootstrap implementation tracking"
              >
                <div className={styles.bootstrapImplementationHeading}>
                  <strong>Implementation tracking</strong>
                  <span>STATIC PROJECT STATUS · NOT RUNTIME HEALTH</span>
                </div>
                <ul>
                  <li>
                    <span>Evidence-provider contract</span>
                    <b className={styles.policyDefined}>DEFINED</b>
                  </li>
                  <li>
                    <span>Operator authorization and controlled invocation adapter</span>
                    <b className={styles.policyPending}>NOT CONFIGURED</b>
                  </li>
                  <li>
                    <span>Trusted proofing and appointed reviewer adapters</span>
                    <b className={styles.policyPending}>NOT CONFIGURED</b>
                  </li>
                  <li>
                    <span>Transactional bootstrap coordinator</span>
                    <b className={styles.policyPending}>NOT IMPLEMENTED</b>
                  </li>
                  <li>
                    <span>Controlled operator ceremony and independent audit sink</span>
                    <b className={styles.policyPending}>NOT IMPLEMENTED</b>
                  </li>
                </ul>
              </div>
              <p className={styles.bootstrapBoundary}>
                This console preview has no bootstrap action, public setup endpoint, operator
                command, or live readiness status. Production use remains blocked until the
                operational controls are implemented and rehearsed.
              </p>
            </section>

            <aside className={styles.principles}>
              <p className={styles.eyebrow}>SECURITY BY DESIGN</p>
              <h2>Separate authority. Explicit access.</h2>
              <ul>
                <li>Platform roles never imply tenant membership.</li>
                <li>Support access requires an approved, scoped, time-limited grant.</li>
                <li>Privileged actions require server-side authorization and audit evidence.</li>
                <li>Navigation visibility is not an authorization control.</li>
              </ul>
              <span>PLATFORM TRUST BOUNDARY</span>
            </aside>
          </div>

          <footer className={styles.footer}>
            KIVORA Platform Console <span>·</span> Static design preview · No live operational
            access
          </footer>
        </div>
      </section>
    </main>
  );
}
