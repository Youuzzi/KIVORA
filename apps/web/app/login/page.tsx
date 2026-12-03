'use client';

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import {
  CustomerApiError,
  customerLogin,
  getCustomerSession,
} from '../../lib/customer-api';

export default function CustomerLoginPage() {
  const router = useRouter();
  const [organizationSlug, setOrganizationSlug] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);

  useEffect(() => {
    let active = true;
    getCustomerSession()
      .then(() => {
        if (active) {
          router.replace('/workspace');
        }
      })
      .catch(() => {
        if (active) {
          setCheckingSession(false);
        }
      });

    return () => {
      active = false;
    };
  }, [router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setSubmitting(true);

    try {
      await customerLogin({
        email: email.trim(),
        password,
        organizationSlug: organizationSlug.trim().toLowerCase(),
      });
      router.replace('/workspace');
    } catch (requestError) {
      if (requestError instanceof CustomerApiError && requestError.status === 429) {
        setError('Too many attempts. Wait a little before trying again.');
      } else if (requestError instanceof CustomerApiError && requestError.status === 503) {
        setError('Sign-in is temporarily unavailable. Please try again shortly.');
      } else {
        setError('The workspace, email, or password could not be verified.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (checkingSession) {
    return (
      <main className="customer-auth-page">
        <div className="customer-auth-loading">Checking your secure session…</div>
      </main>
    );
  }

  return (
    <main className="customer-auth-page">
      <div className="customer-auth-card">
        <a className="customer-auth-brand" href="/" aria-label="KIVORA home">
          KIVORA<span>.</span>
        </a>
        <p className="customer-auth-eyebrow">YOUR CONTENT WORKSPACE</p>
        <h1>Welcome back.</h1>
        <p className="customer-auth-intro">
          Sign in to manage the content that powers your digital experience.
        </p>

        <form className="customer-auth-form" onSubmit={handleSubmit}>
          <label>
            <span>Workspace slug</span>
            <input
              autoComplete="organization"
              value={organizationSlug}
              onChange={(event) => setOrganizationSlug(event.target.value)}
              placeholder="your-workspace"
              maxLength={63}
              required
            />
          </label>
          <label>
            <span>Email address</span>
            <input
              autoComplete="username"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@company.com"
              maxLength={320}
              required
            />
          </label>
          <label>
            <span>Password</span>
            <input
              autoComplete="current-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder="Enter your password"
              maxLength={128}
              required
            />
          </label>

          {error ? (
            <p className="customer-auth-error" role="alert">
              {error}
            </p>
          ) : null}

          <button className="customer-auth-submit" type="submit" disabled={submitting}>
            {submitting ? 'Signing in…' : 'Sign in to workspace'}
          </button>
        </form>

        <div className="customer-auth-footnote">
          <span>Protected by secure, HttpOnly session cookies.</span>
          <a href="/preview/workspace">Explore the preview</a>
        </div>
      </div>
      <footer className="customer-auth-footer">
        <span>Independent by design.</span>
        <span>A ZiroCraft product</span>
      </footer>
    </main>
  );
}
