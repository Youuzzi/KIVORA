export default function HomePage() {
  return (
    <main className="shell">
      <nav className="topbar" aria-label="Main navigation">
        <a className="wordmark" href="/" aria-label="KIVORA home">
          KIVORA<span>.</span>
        </a>
        <div className="customer-landing-actions">
          <span className="status">FOUNDATION PREVIEW</span>
          <a className="customer-login-nav" href="/login">Customer sign in ↗</a>
        </div>
      </nav>
      <section className="hero">
        <p className="eyebrow">CONTENT, WITHOUT THE COUPLING</p>
        <h1>
          Your content.
          <br />
          <span>Everywhere it needs to be.</span>
        </h1>
        <p className="intro">
          KIVORA is an API-first headless CMS built to keep your content independent from the
          websites and applications that bring it to life.
        </p>
        <div className="hero-note">
          <span className="pulse" />
          Product foundation is being assembled.
        </div>
      </section>
      <footer>
        <span>Independent by design.</span>
        <span>A ZiroCraft product</span>
      </footer>
    </main>
  );
}
