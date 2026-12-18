/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { AdminAuthGate } from './components/AdminAuthGate';
import { AdminPanel } from './components/AdminPanel';
import { WorkerView } from './components/WorkerView';
import { fetchAdminAuthStatus } from './lib/workflowApi';

function getWorkerTokenFromUrl(): string | null {
  try {
    const params = new URLSearchParams(window.location.search);
    const val = (params.get('w') || params.get('worker') || '').trim();
    return val || null;
  } catch {
    return null;
  }
}

export default function App() {
  const [directWorkerToken, setDirectWorkerToken] = useState<string | null>(() =>
    getWorkerTokenFromUrl()
  );
  const [previewWorkerToken, setPreviewWorkerToken] = useState<string | null>(null);

  const [authLoading, setAuthLoading] = useState<boolean>(() => !getWorkerTokenFromUrl());
  const [adminConfigured, setAdminConfigured] = useState<boolean>(false);
  const [adminAuthenticated, setAdminAuthenticated] = useState<boolean>(false);

  const checkAdminAuth = useCallback(async () => {
    setAuthLoading(true);
    try {
      const status = await fetchAdminAuthStatus();
      setAdminConfigured(status.configured);
      setAdminAuthenticated(status.authenticated);
    } catch {
      setAdminAuthenticated(false);
    } finally {
      setAuthLoading(false);
    }
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setDirectWorkerToken(getWorkerTokenFromUrl());
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    if (!directWorkerToken) {
      void checkAdminAuth();
    }
  }, [directWorkerToken, checkAdminAuth]);

  // 1. Direct Private Worker Link (/?w=<private-token>) -> Strictly isolated today-only 40-post dashboard, NO Admin Panel access
  if (directWorkerToken) {
    return <WorkerView workerToken={directWorkerToken} />;
  }

  // 2. Admin Panel Route (/) -> Strictly locked behind Admin-only password
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F3F6FA] flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-slate-200 border-t-blue-600 rounded-full animate-spin" />
      </div>
    );
  }

  if (!adminAuthenticated) {
    return (
      <AdminAuthGate
        configured={adminConfigured}
        onAuthenticated={() => {
          setAdminConfigured(true);
          setAdminAuthenticated(true);
        }}
      />
    );
  }

  // 3. Authenticated Admin previewing a worker's 40-post dashboard
  if (previewWorkerToken) {
    return (
      <WorkerView
        workerToken={previewWorkerToken}
        onBackToAdmin={() => setPreviewWorkerToken(null)}
      />
    );
  }

  // 4. Authenticated Admin Panel
  return (
    <AdminPanel
      onOpenWorkerPreview={(token) => setPreviewWorkerToken(token)}
      onLocked={() => {
        setPreviewWorkerToken(null);
        setAdminAuthenticated(false);
        setAdminConfigured(true);
      }}
    />
  );
}
