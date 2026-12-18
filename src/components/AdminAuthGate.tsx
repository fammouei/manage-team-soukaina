import React, { useState } from 'react';
import { AlertCircle, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { loginAdmin, setupAdminPassword } from '../lib/workflowApi';

interface AdminAuthGateProps {
  configured: boolean;
  onAuthenticated: () => void;
}

export const AdminAuthGate: React.FC<AdminAuthGateProps> = ({
  configured,
  onAuthenticated,
}) => {
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!configured) {
      if (password.length < 6) {
        setError('Admin password must be at least 6 characters.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (configured) {
        await loginAdmin(password);
      } else {
        await setupAdminPassword(password);
      }
      setPassword('');
      setConfirmPassword('');
      onAuthenticated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F6FA] flex flex-col">
      <header className="bg-white border-b border-slate-200 px-6 h-16 flex items-center justify-between">
        <span className="text-base font-bold tracking-tight text-slate-900">
          FAHD WORKFLOW
        </span>
        <span className="text-xs font-medium text-slate-500">Admin Panel Only</span>
      </header>

      <main className="flex-1 flex items-center justify-center p-4">
        <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-7 space-y-6">
          <div className="space-y-2 text-center">
            <div className="w-11 h-11 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center mx-auto">
              {configured ? <Lock className="w-5 h-5" /> : <ShieldCheck className="w-5 h-5" />}
            </div>
            <h1 className="text-lg font-bold text-slate-900">
              {configured ? 'Admin Panel Locked' : 'Set Your Admin Password'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {configured
                ? 'Only the administrator can open this panel. Workers must use their personal private link.'
                : 'Create your private password to lock the Admin Panel so only you can manage worker sheets and daily tracking.'}
            </p>
          </div>

          {error && (
            <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="admin-pw"
                className="block text-xs font-medium text-slate-700 mb-1.5"
              >
                {configured ? 'Admin Password' : 'New Admin Password'}
              </label>
              <input
                id="admin-pw"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={configured ? 'Enter your admin password' : 'At least 6 characters'}
                autoComplete={configured ? 'current-password' : 'new-password'}
                required
                minLength={configured ? 1 : 6}
                maxLength={128}
                className="w-full h-11 px-3.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-blue-600"
              />
            </div>

            {!configured && (
              <div>
                <label
                  htmlFor="admin-pw-confirm"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  Confirm Admin Password
                </label>
                <input
                  id="admin-pw-confirm"
                  type="password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  autoComplete="new-password"
                  required
                  minLength={6}
                  maxLength={128}
                  className="w-full h-11 px-3.5 text-sm bg-slate-50 border border-slate-200 rounded-xl focus:bg-white focus:outline-none focus:border-blue-600"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              {submitting
                ? configured
                  ? 'Unlocking...'
                  : 'Locking Admin Panel...'
                : configured
                ? 'Unlock Admin Panel'
                : 'Lock & Open Admin Panel'}
            </button>
          </form>
        </div>
      </main>
    </div>
  );
};
