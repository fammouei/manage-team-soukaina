import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  FolderSearch,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { GoogleSignInButton } from '../GoogleSignInButton';
import {
  fetchSpreadsheetMetadata,
  GoogleAuthExpiredError,
  listGoogleSpreadsheets,
  previewWorksheetColumns,
  type SheetSyncResult,
} from '../../lib/googleApi';
import { saveSheetSettings } from '../../lib/firestoreService';
import { extractSpreadsheetId } from '../../lib/validation';
import type {
  GoogleSpreadsheetSummary,
  GoogleWorksheetInfo,
  SheetSettings,
} from '../../types';

interface AdminSheetsSettingsProps {
  settings: SheetSettings | null;
  googleConnected: boolean;
  onConnectGoogle: () => Promise<void>;
  onRunSync: (overrideConfig?: {
    spreadsheetId: string;
    spreadsheetName: string;
    sheetName: string;
    idColumn: string;
    imageColumn: string;
    commentColumn: string;
  }) => Promise<SheetSyncResult | null>;
  syncing: boolean;
  lastSyncSummary: {
    created: number;
    updated: number;
    stats: SheetSyncResult['stats'];
  } | null;
}

export const AdminSheetsSettings: React.FC<AdminSheetsSettingsProps> = ({
  settings,
  googleConnected,
  onConnectGoogle,
  onRunSync,
  syncing,
  lastSyncSummary,
}) => {
  const [connecting, setConnecting] = useState(false);
  const [spreadsheets, setSpreadsheets] = useState<GoogleSpreadsheetSummary[]>([]);
  const [loadingSheets, setLoadingSheets] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [manualUrlInput, setManualUrlInput] = useState('');

  const [spreadsheetId, setSpreadsheetId] = useState(settings?.spreadsheetId || '');
  const [spreadsheetName, setSpreadsheetName] = useState(settings?.spreadsheetName || '');
  const [worksheets, setWorksheets] = useState<GoogleWorksheetInfo[]>([]);
  const [loadingTabs, setLoadingTabs] = useState(false);
  const [sheetName, setSheetName] = useState(settings?.sheetName || '');

  const [detectedHeaders, setDetectedHeaders] = useState<string[]>([]);
  const [excludedColumns, setExcludedColumns] = useState<string[]>([]);
  const [idColumn, setIdColumn] = useState(settings?.idColumn || 'ID');
  const [imageColumn, setImageColumn] = useState(settings?.imageColumn || 'Image');
  const [commentColumn, setCommentColumn] = useState(settings?.commentColumn || 'COMMENT');

  const [autoSyncEnabled, setAutoSyncEnabled] = useState(settings?.autoSyncEnabled ?? false);
  const [autoSyncIntervalMinutes, setAutoSyncIntervalMinutes] = useState(
    settings?.autoSyncIntervalMinutes ?? 15
  );

  const [savingSettings, setSavingSettings] = useState(false);
  const [statusNotice, setStatusNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  // Sync local form state when saved Firestore settings load
  useEffect(() => {
    if (!settings) return;
    setSpreadsheetId(settings.spreadsheetId);
    setSpreadsheetName(settings.spreadsheetName);
    setSheetName(settings.sheetName);
    setIdColumn(settings.idColumn || 'ID');
    setImageColumn(settings.imageColumn || 'Image');
    setCommentColumn(settings.commentColumn || 'COMMENT');
    setAutoSyncEnabled(settings.autoSyncEnabled);
    setAutoSyncIntervalMinutes(settings.autoSyncIntervalMinutes || 15);
  }, [settings]);

  const loadSpreadsheets = async (q = '') => {
    if (!googleConnected) return;
    setLoadingSheets(true);
    setStatusNotice(null);
    try {
      const files = await listGoogleSpreadsheets(q);
      setSpreadsheets(files);
    } catch (err) {
      setStatusNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to browse Google Spreadsheets.',
      });
    } finally {
      setLoadingSheets(false);
    }
  };

  useEffect(() => {
    if (googleConnected) {
      void loadSpreadsheets();
    }
  }, [googleConnected]);

  const handleSelectSpreadsheet = async (id: string, fallbackName = '') => {
    setSpreadsheetId(id);
    setSpreadsheetName(fallbackName);
    setWorksheets([]);
    setDetectedHeaders([]);
    setExcludedColumns([]);
    setLoadingTabs(true);
    setStatusNotice(null);

    try {
      const meta = await fetchSpreadsheetMetadata(id);
      setSpreadsheetId(meta.spreadsheetId);
      setSpreadsheetName(meta.spreadsheetName);
      setWorksheets(meta.worksheets);

      const preferredTab =
        meta.worksheets.find((w) => w.title === sheetName)?.title ||
        meta.worksheets[0]?.title ||
        '';
      setSheetName(preferredTab);

      if (preferredTab) {
        await inspectColumns(meta.spreadsheetId, preferredTab);
      }
    } catch (err) {
      setStatusNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to read spreadsheet worksheets.',
      });
    } finally {
      setLoadingTabs(false);
    }
  };

  const inspectColumns = async (targetSpreadsheetId: string, targetSheetName: string) => {
    if (!targetSpreadsheetId || !targetSheetName) return;
    try {
      const preview = await previewWorksheetColumns(targetSpreadsheetId, targetSheetName);
      setDetectedHeaders(preview.headers);
      setExcludedColumns(preview.excludedColumns);
      if (preview.idColumn) setIdColumn(preview.idColumn);
      if (preview.imageColumn) setImageColumn(preview.imageColumn);
      if (preview.commentColumn) setCommentColumn(preview.commentColumn);
    } catch (err) {
      setStatusNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Unable to inspect worksheet columns.',
      });
    }
  };

  const handleConnectClick = async () => {
    setConnecting(true);
    setStatusNotice(null);
    try {
      await onConnectGoogle();
      setStatusNotice({
        type: 'success',
        message: 'Google Sheets & Drive connected in read-only mode.',
      });
    } catch (err) {
      setStatusNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Google authorization was cancelled or failed.',
      });
    } finally {
      setConnecting(false);
    }
  };

  const handleSaveConfig = async () => {
    if (!spreadsheetId || !sheetName) {
      setStatusNotice({ type: 'error', message: 'Select a spreadsheet and worksheet before saving.' });
      return;
    }
    setSavingSettings(true);
    setStatusNotice(null);
    try {
      await saveSheetSettings({
        spreadsheetId,
        spreadsheetName: spreadsheetName || spreadsheetId,
        sheetName,
        idColumn: idColumn || 'ID',
        imageColumn: imageColumn || 'Image',
        commentColumn: commentColumn || 'COMMENT',
        autoSyncEnabled,
        autoSyncIntervalMinutes,
        lastSyncIso: settings?.lastSyncIso || '',
        lastSyncStatus: settings?.lastSyncStatus || 'idle',
        lastSyncMessage: settings?.lastSyncMessage || '',
        lastSyncedCount: settings?.lastSyncedCount || 0,
      });
      setStatusNotice({ type: 'success', message: 'Google Sheets configuration saved.' });
    } catch (err) {
      setStatusNotice({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to save configuration.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleManualSync = async () => {
    if (!spreadsheetId || !sheetName) {
      setStatusNotice({ type: 'error', message: 'Select a spreadsheet and worksheet first.' });
      return;
    }
    setStatusNotice(null);
    try {
      const result = await onRunSync({
        spreadsheetId,
        spreadsheetName: spreadsheetName || spreadsheetId,
        sheetName,
        idColumn: idColumn || 'ID',
        imageColumn: imageColumn || 'Image',
        commentColumn: commentColumn || 'COMMENT',
      });
      if (result) {
        setStatusNotice({
          type: 'success',
          message: `Synchronized ${result.stats.parsedRecords} posts (${result.stats.cachedImages} Drive images cached, ${result.stats.imageErrors} image errors, ${result.stats.duplicateIdsSkipped} duplicate IDs skipped).`,
        });
      }
    } catch (err) {
      const msg =
        err instanceof GoogleAuthExpiredError
          ? err.message
          : err instanceof Error
          ? err.message
          : 'Synchronization failed.';
      setStatusNotice({ type: 'error', message: msg });
    }
  };

  const handleUseManualLink = () => {
    const extracted = extractSpreadsheetId(manualUrlInput);
    if (!extracted) {
      setStatusNotice({
        type: 'error',
        message: 'Could not extract a Google Spreadsheet ID from that URL or ID.',
      });
      return;
    }
    void handleSelectSpreadsheet(extracted, '');
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">Google Sheets &amp; Drive Integration</h2>
        <p className="text-sm text-slate-500 mt-1">
          Connect your Google account in strict read-only mode to synchronize daily posts and retrieve private Google Drive images securely.
        </p>
      </div>

      {statusNotice && (
        <div
          className={`p-4 rounded-xl border text-sm flex items-start gap-3 ${
            statusNotice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          {statusNotice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
          )}
          <div className="leading-relaxed">{statusNotice.message}</div>
        </div>
      )}

      {/* Step 1: Google Account Connection Card */}
      <section className="bg-white border border-slate-200 rounded-xl p-6">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-slate-900">
              1. Administrator Google Authorization
            </h3>
            <p className="text-sm text-slate-600 max-w-2xl">
              {googleConnected
                ? 'Your Google account is authorized for read-only access to Google Sheets and Google Drive for this session. Original spreadsheets are never modified.'
                : 'Authorization is required to browse your spreadsheets, read worksheet rows, and fetch private Google Drive images. Workers never gain access to your Google account.'}
            </p>
          </div>
          <div className="shrink-0">
            <GoogleSignInButton
              onClick={handleConnectClick}
              disabled={connecting}
              label={
                connecting
                  ? 'Connecting...'
                  : googleConnected
                  ? 'Reconnect Google Account'
                  : 'Connect Google Sheets & Drive'
              }
            />
          </div>
        </div>

        <div className="mt-4 pt-4 border-t border-slate-100 flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-slate-500">
          <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            Read-only permissions: spreadsheets.readonly &amp; drive.readonly
          </span>
          <span>Status: {googleConnected ? 'Authorized (Active Session)' : 'Authorization Required'}</span>
          {settings?.lastSyncIso && (
            <span className="font-mono tabular-nums">
              Last Sync: {new Date(settings.lastSyncIso).toLocaleString()}
            </span>
          )}
        </div>
      </section>

      {/* Step 2: Spreadsheet & Worksheet Picker */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900">2. Select Spreadsheet &amp; Worksheet</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Pick a Google Sheet from your Drive or paste a spreadsheet URL/ID directly.
            </p>
          </div>
          {googleConnected && (
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void loadSpreadsheets(searchQuery)}
                placeholder="Search Drive spreadsheets..."
                className="h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600 w-56"
              />
              <button
                type="button"
                onClick={() => void loadSpreadsheets(searchQuery)}
                disabled={loadingSheets}
                className="h-9 px-3 inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors"
              >
                <FolderSearch className="w-3.5 h-3.5" />
                {loadingSheets ? 'Loading...' : 'Search'}
              </button>
            </div>
          )}
        </div>

        {/* Manual Spreadsheet URL/ID input */}
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={manualUrlInput}
            onChange={(e) => setManualUrlInput(e.target.value)}
            placeholder="Paste Google Sheets URL or Spreadsheet ID..."
            disabled={!googleConnected}
            className="flex-1 h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:bg-white focus:outline-none focus:border-blue-600 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={handleUseManualLink}
            disabled={!googleConnected || !manualUrlInput.trim()}
            className="h-10 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            Load Spreadsheet
          </button>
        </div>

        {/* Drive Spreadsheets List */}
        {googleConnected && spreadsheets.length > 0 && (
          <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-56 overflow-y-auto">
            {spreadsheets.map((file) => {
              const selected = file.id === spreadsheetId;
              return (
                <button
                  key={file.id}
                  type="button"
                  onClick={() => void handleSelectSpreadsheet(file.id, file.name)}
                  className={`w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 transition-colors ${
                    selected ? 'bg-blue-50 text-blue-900' : 'hover:bg-slate-50 text-slate-800'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <FileSpreadsheet
                      className={`w-4 h-4 shrink-0 ${selected ? 'text-blue-600' : 'text-emerald-600'}`}
                    />
                    <span className="text-sm font-medium truncate">{file.name}</span>
                  </div>
                  <span className="text-xs text-slate-500 font-mono shrink-0">
                    {file.modifiedTime ? new Date(file.modifiedTime).toLocaleDateString() : ''}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {/* Selected Spreadsheet & Worksheet Row */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1.5">
              Active Spreadsheet
            </label>
            <div className="h-10 px-3 flex items-center bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-800 truncate">
              {spreadsheetName || spreadsheetId || 'None selected'}
            </div>
          </div>
          <div>
            <label htmlFor="worksheet-select" className="block text-xs font-medium text-slate-600 mb-1.5">
              Worksheet Tab
            </label>
            {worksheets.length > 0 ? (
              <select
                id="worksheet-select"
                value={sheetName}
                onChange={(e) => {
                  const tab = e.target.value;
                  setSheetName(tab);
                  void inspectColumns(spreadsheetId, tab);
                }}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              >
                {worksheets.map((ws) => (
                  <option key={ws.sheetId} value={ws.title}>
                    {ws.title} ({ws.rowCount} rows)
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="worksheet-select"
                type="text"
                value={sheetName}
                onChange={(e) => setSheetName(e.target.value)}
                placeholder={loadingTabs ? 'Loading worksheets...' : 'Select a spreadsheet to load tabs'}
                className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
              />
            )}
          </div>
        </div>
      </section>

      {/* Step 3: Dynamic Column Mapping & Data Isolation Verification */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div>
          <h3 className="text-base font-semibold text-slate-900">
            3. Column Mapping &amp; Worker Data Isolation
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Only Image and COMMENT are displayed to workers. ID is used internally to prevent duplicates. All other columns (TITLE, STORY, Split Part 1, Split Part 2, URL) are discarded on the server.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {[
            { label: 'Internal Record ID Column', value: idColumn, setter: setIdColumn, fallback: 'ID' },
            { label: 'Image Column (Exposed to Workers)', value: imageColumn, setter: setImageColumn, fallback: 'Image' },
            { label: 'Comment Column (Exposed to Workers)', value: commentColumn, setter: setCommentColumn, fallback: 'COMMENT' },
          ].map((col) => (
            <div key={col.label}>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">{col.label}</label>
              {detectedHeaders.length > 0 ? (
                <select
                  value={col.value}
                  onChange={(e) => col.setter(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                >
                  <option value="">Select column...</option>
                  {detectedHeaders.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={col.value}
                  onChange={(e) => col.setter(e.target.value)}
                  placeholder={col.fallback}
                  className="w-full h-10 px-3 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-blue-600"
                />
              )}
            </div>
          ))}
        </div>

        {excludedColumns.length > 0 && (
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
            <span className="font-semibold text-slate-800">Excluded internal columns (never shown to workers): </span>
            {excludedColumns.join(', ')}
          </div>
        )}

        {/* Auto-sync & Actions */}
        <div className="pt-4 border-t border-slate-100 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSyncEnabled}
                onChange={(e) => setAutoSyncEnabled(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              Auto-sync while admin console is open
            </label>
            {autoSyncEnabled && (
              <select
                value={autoSyncIntervalMinutes}
                onChange={(e) => setAutoSyncIntervalMinutes(Number(e.target.value))}
                className="h-8 px-2.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-700"
              >
                <option value={5}>Every 5 min</option>
                <option value={15}>Every 15 min</option>
                <option value={30}>Every 30 min</option>
                <option value={60}>Every 60 min</option>
              </select>
            )}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleSaveConfig}
              disabled={savingSettings || !spreadsheetId || !sheetName}
              className="h-10 px-4 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {savingSettings ? 'Saving...' : 'Save Settings'}
            </button>
            <button
              type="button"
              onClick={handleManualSync}
              disabled={syncing || !googleConnected || !spreadsheetId || !sheetName}
              className="h-10 px-4 inline-flex items-center gap-2 text-sm font-medium text-white bg-blue-600 rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing & Caching Drive Images...' : 'Sync Now'}
            </button>
          </div>
        </div>
      </section>

      {/* Last Sync Diagnostics */}
      {(lastSyncSummary || settings?.lastSyncMessage) && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Synchronization Status</h3>
          {lastSyncSummary ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-sm">
              <div>
                <p className="text-xs text-slate-500">Rows Synced</p>
                <p className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                  {lastSyncSummary.stats.parsedRecords}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">New Records</p>
                <p className="font-mono tabular-nums font-semibold text-blue-700 mt-0.5">
                  {lastSyncSummary.created}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Updated</p>
                <p className="font-mono tabular-nums font-semibold text-slate-900 mt-0.5">
                  {lastSyncSummary.updated}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Drive Images Ready</p>
                <p className="font-mono tabular-nums font-semibold text-emerald-700 mt-0.5">
                  {lastSyncSummary.stats.cachedImages}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Image Errors / Missing</p>
                <p className="font-mono tabular-nums font-semibold text-red-600 mt-0.5">
                  {lastSyncSummary.stats.imageErrors + lastSyncSummary.stats.missingImages}
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500">Duplicate IDs Skipped</p>
                <p className="font-mono tabular-nums font-semibold text-slate-600 mt-0.5">
                  {lastSyncSummary.stats.duplicateIdsSkipped}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-600">
              {settings?.lastSyncMessage || 'Ready to synchronize.'}
            </p>
          )}
        </section>
      )}
    </div>
  );
};
