import React from 'react';
import { CheckSquare, FileSpreadsheet, ShieldCheck } from 'lucide-react';
import { GoogleSignInButton } from './GoogleSignInButton';

interface SignedOutScreenProps {
  onSignIn: () => void;
  isSigningIn: boolean;
  notice: string | null;
}

export const SignedOutScreen: React.FC<SignedOutScreenProps> = ({
  onSignIn,
  isSigningIn,
  notice,
}) => {
  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="h-16 bg-white border-b border-slate-200 px-6 flex items-center justify-between">
        <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
          FAHD WORKFLOW MANAGER
        </span>
        <span className="text-xs text-slate-500 hidden sm:inline">
          Google Sheets &amp; Drive Daily Task Platform
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-4xl w-full grid grid-cols-1 lg:grid-cols-12 bg-white border border-slate-200 rounded-2xl overflow-hidden">
          {/* Left Panel: Purpose & Capabilities */}
          <div className="lg:col-span-7 p-8 sm:p-10 space-y-6">
            <div className="space-y-3">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
                Daily post workflows without opening spreadsheets
              </h1>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                Synchronize daily 40-post batches directly from Google Sheets and Google Drive, distribute tasks cleanly across your team, and track every completion in real time.
              </p>
            </div>

            <div className="space-y-4 pt-2 border-t border-slate-100">
              <div className="flex items-start gap-3">
                <FileSpreadsheet className="w-5 h-5 text-blue-600 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Read-only Google Sheets &amp; Drive sync
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Administrators connect Google Sheets and Drive to fetch original images and exact comments without modifying source spreadsheets.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <CheckSquare className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Step-by-step worker task dashboard
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Workers view one assigned post at a time with its original image and comment, resuming automatically where they left off.
                  </p>
                </div>
              </div>

              <div className="flex items-start gap-3">
                <ShieldCheck className="w-5 h-5 text-slate-700 shrink-0 mt-0.5" />
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">
                    Strict role-based isolation
                  </h2>
                  <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                    Internal spreadsheet columns and administrator credentials stay completely hidden from worker accounts.
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Right Panel: Sign-In Action */}
          <div className="lg:col-span-5 bg-slate-50/70 border-t lg:border-t-0 lg:border-l border-slate-200 p-8 sm:p-10 flex flex-col justify-center space-y-5">
            <div className="space-y-1.5">
              <h2 className="text-lg font-semibold text-slate-900">Sign in to your workspace</h2>
              <p className="text-xs text-slate-600 leading-relaxed">
                Use your Google account. Administrators are routed to the management console; registered workers open their daily task workflow automatically.
              </p>
            </div>

            {notice && (
              <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 leading-relaxed">
                {notice}
              </div>
            )}

            <GoogleSignInButton
              onClick={onSignIn}
              disabled={isSigningIn}
              label={isSigningIn ? 'Signing in...' : 'Sign in with Google'}
              className="w-full"
            />

            <p className="text-[11px] text-slate-500 leading-relaxed">
              Worker accounts never request Google Drive or Google Sheets permissions. Only administrators authorize read-only Workspace access inside Settings.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
};
