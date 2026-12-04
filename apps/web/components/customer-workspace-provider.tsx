'use client';

import type { ReactNode } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { usePathname, useRouter } from 'next/navigation';
import {
  CustomerApiError,
  customerLogout,
  getCurrentOrganization,
  getCustomerSession,
  type CustomerOrganization,
  type CustomerSession,
} from '../lib/customer-api';

interface CustomerWorkspaceContextValue {
  session: CustomerSession;
  organization: CustomerOrganization;
  refreshWorkspace: () => Promise<void>;
}

const CustomerWorkspaceContext = createContext<CustomerWorkspaceContextValue | null>(null);

export function useCustomerWorkspace(): CustomerWorkspaceContextValue {
  const value = useContext(CustomerWorkspaceContext);
  if (!value) {
    throw new Error('useCustomerWorkspace must be used inside CustomerWorkspaceProvider.');
  }
  return value;
}

export function CustomerWorkspaceProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [session, setSession] = useState<CustomerSession | null>(null);
  const [organization, setOrganization] = useState<CustomerOrganization | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [signOutError, setSignOutError] = useState('');

  const refreshWorkspace = useCallback(async () => {
    const currentSession = await getCustomerSession();
    const currentOrganization = await getCurrentOrganization();
    setSession(currentSession);
    setOrganization(currentOrganization);
    setLoadError('');
  }, []);

  useEffect(() => {
    let active = true;

    async function loadWorkspace() {
      try {
        const [currentSession, currentOrganization] = await Promise.all([
          getCustomerSession(),
          getCurrentOrganization(),
        ]);
        if (active) {
          setSession(currentSession);
          setOrganization(currentOrganization);
          setLoadError('');
        }
      } catch (error) {
        if (active && error instanceof CustomerApiError && error.status === 401) {
          router.replace('/login');
          return;
        }
        if (active) {
          setLoadError('Your workspace could not be loaded. Refresh and try again.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void loadWorkspace();
    return () => {
      active = false;
    };
  }, [router]);

  const signOut = useCallback(async () => {
    setSignOutError('');
    try {
      await customerLogout();
      router.replace('/login');
    } catch (error) {
      if (error instanceof CustomerApiError && error.status === 401) {
        router.replace('/login');
        return;
      }
      setSignOutError('Sign out could not be completed. Check your connection and try again.');
    }
  }, [router]);

  const contextValue = useMemo(
    () =>
      session && organization
        ? { session, organization, refreshWorkspace }
        : null,
    [organization, refreshWorkspace, session],
  );

  if (loading) {
    return (
      <main className="customer-workspace-loading">
        <span className="customer-loading-mark">K</span>
        <p>Opening your workspace…</p>
      </main>
    );
  }

  if (!contextValue) {
    return (
      <main className="customer-workspace-loading">
        <span className="customer-loading-mark">K</span>
        <p role="alert">{loadError || 'Your workspace is not available.'}</p>
        <button type="button" onClick={() => window.location.reload()}>
          Try again
        </button>
      </main>
    );
  }

  const { session: currentSession, organization: currentOrganization } = contextValue;
  const isContentActive = pathname.startsWith('/workspace/content');

  return (
    <CustomerWorkspaceContext.Provider value={contextValue}>
      <main className="customer-workspace">
        <aside className="customer-workspace-sidebar">
          <a className="customer-workspace-brand" href="/">
            KIVORA<span>.</span>
          </a>
          <div className="customer-workspace-identity">
            <span className="customer-workspace-avatar">
              {currentOrganization.displayName.slice(0, 1).toUpperCase()}
            </span>
            <span>
              <strong>{currentOrganization.displayName}</strong>
              <small>{currentOrganization.slug}</small>
            </span>
          </div>
          <p className="customer-workspace-label">WORKSPACE</p>
          <nav className="customer-workspace-nav" aria-label="Customer workspace">
            <a
              className={pathname === '/workspace' ? 'active' : ''}
              href="/workspace"
              aria-current={pathname === '/workspace' ? 'page' : undefined}
            >
              <span>◫</span> Overview
            </a>
            <a
              className={isContentActive ? 'active' : ''}
              href="/workspace/content"
              aria-current={isContentActive ? 'page' : undefined}
            >
              <span>▤</span> Content
            </a>
          </nav>
          <div className="customer-workspace-sidebar-bottom">
            <span className="customer-role-chip">{currentSession.role}</span>
            <div className="customer-account-row">
              <span className="customer-account-avatar">
                {currentSession.role.slice(0, 2)}
              </span>
              <span>
                <strong>Customer account</strong>
                <small>Secure session</small>
              </span>
            </div>
            <button className="customer-signout-button" type="button" onClick={signOut}>
              Sign out <span>↗</span>
            </button>
          </div>
        </aside>

        <section className="customer-workspace-main">
          <header className="customer-workspace-topbar">
            <div>
              <span>YOUR WORKSPACE</span>
              <strong>{currentOrganization.displayName}</strong>
            </div>
            <div className="customer-topbar-actions">
              <span className="customer-session-indicator"><i /> Secure session</span>
              <button className="customer-topbar-signout" type="button" onClick={signOut}>Sign out</button>
            </div>
          </header>
          <div className="customer-workspace-page">
            {signOutError ? <p className="customer-inline-error" role="alert">{signOutError}</p> : null}
            {children}
          </div>
        </section>
      </main>
    </CustomerWorkspaceContext.Provider>
  );
}
