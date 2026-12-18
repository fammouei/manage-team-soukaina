import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Database,
  FileSpreadsheet,
  Layers,
  LogOut,
  Menu,
  RefreshCw,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  connectAdminGoogleWorkspace,
  getWorkspaceAccessToken,
} from '../../lib/firebase';
import {
  saveSheetSettings,
  subscribeAllAssignmentsAdmin,
  subscribeBatches,
  subscribeSheetRecords,
  subscribeSheetSettings,
  subscribeWorkers,
  upsertSyncedSheetRecords,
} from '../../lib/firestoreService';
import {
  GoogleAuthExpiredError,
  syncSpreadsheetFromGoogle,
  type SheetSyncResult,
} from '../../lib/googleApi';
import type {
  DailyBatch,
  SheetRecord,
  SheetSettings,
  TaskAssignment,
  UserProfile,
  Worker,
} from '../../types';
import { AdminOverview } from './AdminOverview';
import { AdminBatchManager } from './AdminBatchManager';
import { AdminWorkerManager } from './AdminWorkerManager';
import { AdminSyncedPool } from './AdminSyncedPool';
import { AdminSheetsSettings } from './AdminSheetsSettings';

type AdminTab = 'overview' | 'batches' | 'pool' | 'workers' | 'sheets';

interface AdminShellProps {
  profile: UserProfile;
  onLogout: () => Promise<void>;
  onSwitchToWorkerView: () => void;
}

const NAV_ITEMS: Array<{ id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview & Reports', icon: BarChart3 },
  { id: 'batches', label: 'Daily Batches', icon: Layers },
  { id: 'pool', label: 'Synced Posts', icon: Database },
  { id: 'workers', label: 'Workers', icon: Users },
  { id: 'sheets', label: 'Google Sheets Setup', icon: FileSpreadsheet },
];

export const AdminShell: React.FC<AdminShellProps> = ({
  profile,
  onLogout,
  onSwitchToWorkerView,
}) => {
  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [workers, setWorkers] = useState<Worker[]>([]);
  const [batches, setBatches] = useState<DailyBatch[]>([]);
  const [assignments, setAssignments] = useState<TaskAssignment[]>([]);
  const [sheetRecords, setSheetRecords] = useState<SheetRecord[]>([]);
  const [settings, setSettings] = useState<SheetSettings | null>(null);

  const [googleConnected, setGoogleConnected] = useState<boolean>(() =>
    Boolean(getWorkspaceAccessToken())
  );
  const [syncing, setSyncing] = useState(false);
  const [lastSyncSummary, setLastSyncSummary] = useState<{
    created: number;
    updated: number;
    stats: SheetSyncResult['stats'];
  } | null>(null);

  const recordsRef = useRef<SheetRecord[]>([]);
  recordsRef.current = sheetRecords;

  useEffect(() => {
    const unsubs = [
      subscribeWorkers(setWorkers),
      subscribeBatches(setBatches),
      subscribeAllAssignmentsAdmin(setAssignments),
      subscribeSheetRecords(setSheetRecords),
      subscribeSheetSettings(setSettings),
    ];
    return () => {
      unsubs.forEach((u) => u());
    };
  }, []);

  const handleConnectGoogle = useCallback(async () => {
    await connectAdminGoogleWorkspace();
    setGoogleConnected(true);
  }, []);

  const handleRunSync = useCallback(
    async (overrideConfig?: {
      spreadsheetId: string;
      spreadsheetName: string;
      sheetName: string;
      idColumn: string;
      imageColumn: string;
      commentColumn: string;
    }): Promise<SheetSyncResult | null> => {
      const cfg = overrideConfig || settings;
      if (!cfg?.spreadsheetId || !cfg?.sheetName) {
        setActiveTab('sheets');
        return null;
      }

      if (!getWorkspaceAccessToken()) {
        setGoogleConnected(false);
        throw new GoogleAuthExpiredError(
          'Google account authorization expired. Please reconnect your Google account in Google Sheets Setup.'
        );
      }

      setSyncing(true);
      try {
        const result = await syncSpreadsheetFromGoogle({
          spreadsheetId: cfg.spreadsheetId,
          sheetName: cfg.sheetName,
          idColumn: cfg.idColumn || 'ID',
          imageColumn: cfg.imageColumn || 'Image',
          commentColumn: cfg.commentColumn || 'COMMENT',
        });

        const upsertRes = await upsertSyncedSheetRecords({
          spreadsheetId: cfg.spreadsheetId,
          sheetName: cfg.sheetName,
          rows: result.records,
          existingRecords: recordsRef.current,
        });

        setLastSyncSummary({
          created: upsertRes.created,
          updated: upsertRes.updated,
          stats: result.stats,
        });

        await saveSheetSettings({
          spreadsheetId: cfg.spreadsheetId,
          spreadsheetName: cfg.spreadsheetName || cfg.spreadsheetId,
          sheetName: cfg.sheetName,
          idColumn: result.detectedColumns.idColumn || cfg.idColumn || 'ID',
          imageColumn: result.detectedColumns.imageColumn || cfg.imageColumn || 'Image',
          commentColumn: result.detectedColumns.commentColumn || cfg.commentColumn || 'COMMENT',
          autoSyncEnabled: settings?.autoSyncEnabled ?? false,
          autoSyncIntervalMinutes: settings?.autoSyncIntervalMinutes ?? 15,
          lastSyncIso: new Date().toISOString(),
          lastSyncStatus: 'success',
          lastSyncMessage: `Synced ${result.stats.parsedRecords} posts (${upsertRes.created} new, ${result.stats.cachedImages} Drive images ready).`,
          lastSyncedCount: result.stats.parsedRecords,
        });

        return result;
      } catch (err) {
        if (err instanceof GoogleAuthExpiredError) {
          setGoogleConnected(false);
        }
        const message = err instanceof Error ? err.message : 'Synchronization failed.';
        if (cfg.spreadsheetId && cfg.sheetName) {
          await saveSheetSettings({
            spreadsheetId: cfg.spreadsheetId,
            spreadsheetName: cfg.spreadsheetName || cfg.spreadsheetId,
            sheetName: cfg.sheetName,
            idColumn: cfg.idColumn || 'ID',
            imageColumn: cfg.imageColumn || 'Image',
            commentColumn: cfg.commentColumn || 'COMMENT',
            autoSyncEnabled: settings?.autoSyncEnabled ?? false,
            autoSyncIntervalMinutes: settings?.autoSyncIntervalMinutes ?? 15,
            lastSyncIso: new Date().toISOString(),
            lastSyncStatus: 'error',
            lastSyncMessage: message.slice(0, 500),
            lastSyncedCount: settings?.lastSyncedCount ?? 0,
          }).catch(() => {});
        }
        throw err;
      } finally {
        setSyncing(false);
      }
    },
    [settings]
  );

  // Automatic periodic synchronization when enabled and Google Workspace token is active
  useEffect(() => {
    if (!settings?.autoSyncEnabled || !googleConnected || !settings.spreadsheetId || !settings.sheetName) {
      return;
    }
    const intervalMs = Math.max(5, settings.autoSyncIntervalMinutes || 15) * 60 * 1000;
    const timer = window.setInterval(() => {
      if (!syncing && getWorkspaceAccessToken()) {
        void handleRunSync().catch(() => {});
      }
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [
    settings?.autoSyncEnabled,
    settings?.autoSyncIntervalMinutes,
    settings?.spreadsheetId,
    settings?.sheetName,
    googleConnected,
    syncing,
    handleRunSync,
  ]);

  const currentTabTitle = NAV_ITEMS.find((i) => i.id === activeTab)?.label || 'Overview';

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <span className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            FAHD WORKFLOW
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <div className="px-2">
            <div className="text-sm font-medium text-slate-900 truncate">{profile.displayName}</div>
            <div className="text-xs text-slate-500 truncate">Administrator · {profile.email}</div>
          </div>
          <button
            type="button"
            onClick={onSwitchToWorkerView}
            className="w-full h-9 px-3 inline-flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg hover:bg-slate-200 transition-colors whitespace-nowrap"
          >
            <UserCheck className="w-3.5 h-3.5" />
            Switch to Worker View
          </button>
          <button
            type="button"
            onClick={() => void onLogout()}
            className="w-full h-9 px-3 inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Mobile Sidebar Drawer */}
      {mobileMenuOpen && (
        <div
          onClick={() => setMobileMenuOpen(false)}
          className="fixed inset-0 z-50 bg-slate-950/50 lg:hidden flex"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-72 max-w-[85vw] bg-white h-full flex flex-col border-r border-slate-200"
          >
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <span className="text-base font-bold tracking-tight text-slate-900">
                FAHD WORKFLOW
              </span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-500 hover:text-slate-900"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors ${
                      active
                        ? 'bg-blue-50 text-blue-700'
                        : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onSwitchToWorkerView();
                }}
                className="w-full h-9 px-3 inline-flex items-center gap-2 text-xs font-medium text-slate-700 bg-slate-100 rounded-lg"
              >
                <UserCheck className="w-3.5 h-3.5" />
                Switch to Worker View
              </button>
              <button
                type="button"
                onClick={() => void onLogout()}
                className="w-full h-9 px-3 inline-flex items-center gap-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
              >
                <LogOut className="w-3.5 h-3.5" />
                Sign Out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Contextual Header */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-8 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-slate-600 hover:text-slate-900"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-400 hidden sm:inline whitespace-nowrap">Admin Console</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <h1 className="font-semibold text-slate-900 truncate">{currentTabTitle}</h1>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {googleConnected && settings?.spreadsheetId && settings?.sheetName ? (
              <button
                type="button"
                onClick={() => void handleRunSync().catch(() => setActiveTab('sheets'))}
                disabled={syncing}
                className="h-9 px-3.5 inline-flex items-center gap-2 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
                {syncing ? 'Syncing...' : 'Sync Now'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setActiveTab('sheets')}
                className="h-9 px-3.5 text-xs font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors whitespace-nowrap"
              >
                Connect Google Sheets
              </button>
            )}
          </div>
        </header>

        {/* Scrollable Workspace */}
        <main className="flex-1 p-4 sm:p-8 max-w-[1400px] w-full mx-auto">
          {activeTab === 'overview' && (
            <AdminOverview
              workers={workers}
              batches={batches}
              assignments={assignments}
              onNavigate={(tab) => setActiveTab(tab)}
            />
          )}

          {activeTab === 'batches' && (
            <AdminBatchManager
              batches={batches}
              assignments={assignments}
              records={sheetRecords}
              workers={workers}
              onNavigateToSheets={() => setActiveTab('sheets')}
              onNavigateToWorkers={() => setActiveTab('workers')}
            />
          )}

          {activeTab === 'pool' && (
            <AdminSyncedPool
              records={sheetRecords}
              googleConnected={googleConnected}
              syncing={syncing}
              onSyncNow={() => void handleRunSync().catch(() => setActiveTab('sheets'))}
              onOpenSettings={() => setActiveTab('sheets')}
            />
          )}

          {activeTab === 'workers' && (
            <AdminWorkerManager workers={workers} assignments={assignments} />
          )}

          {activeTab === 'sheets' && (
            <AdminSheetsSettings
              settings={settings}
              googleConnected={googleConnected}
              onConnectGoogle={handleConnectGoogle}
              onRunSync={handleRunSync}
              syncing={syncing}
              lastSyncSummary={lastSyncSummary}
            />
          )}
        </main>
      </div>
    </div>
  );
};
