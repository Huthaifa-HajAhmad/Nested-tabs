import { useState } from 'react';
import { MAX_IMPORT_JSON_BYTES } from '../core/snapshots';
import type { WorkspaceClientStore } from '../ui/client-store';

function triggerJsonDownload(filename: string, content: string) {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return;
  try {
    const blob = new Blob([content], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch {
    // Headless / jsdom fallback keeps JSON preview textarea populated
  }
}

export function useSnapshotTransfer(store: WorkspaceClientStore) {
  const [snapLabel, setSnapLabel] = useState('');
  const [scrubQueryParams, setScrubQueryParams] = useState(false);
  const [includeRulesOnExport, setIncludeRulesOnExport] = useState(true);
  const [includeSettingsOnExport, setIncludeSettingsOnExport] = useState(true);
  const [exportedJson, setExportedJson] = useState('');
  const [importJsonText, setImportJsonText] = useState('');
  const [importRulesOnImport, setImportRulesOnImport] = useState(true);
  // Importing settings replaces the current ones, so the user has to ask for it.
  const [importSettingsOnImport, setImportSettingsOnImport] = useState(false);
  const [snapStatus, setSnapStatus] = useState<string | null>(null);

  async function handleSaveManualSnapshot() {
    setSnapStatus(null);
    const res = await store.sendCommand({
      type: 'createManualSnapshot',
      ...(snapLabel.trim() ? { label: snapLabel.trim() } : {}),
      scrubQueryParams,
    });
    if (res.ok) {
      setSnapLabel('');
      setSnapStatus(
        scrubQueryParams
          ? 'Saved privacy-scrubbed manual snapshot to IndexedDB.'
          : 'Saved manual snapshot to IndexedDB.',
      );
    }
  }

  async function handleExportSnapshot(snapshotId?: string) {
    setSnapStatus(null);
    const res = await store.sendCommand({
      type: 'exportSnapshotJson',
      ...(snapshotId ? { snapshotId } : {}),
      scrubQueryParams,
      includeRules: includeRulesOnExport,
      includePreferences: includeSettingsOnExport,
    });
    if (res.ok && res.exportedJson) {
      setExportedJson(res.exportedJson);
      triggerJsonDownload(
        snapshotId ? `nested-tabs-${snapshotId}.json` : 'nested-tabs-workspace.json',
        res.exportedJson,
      );
      setSnapStatus(
        scrubQueryParams ? 'Exported privacy-scrubbed snapshot JSON.' : 'Exported snapshot JSON.',
      );
    }
  }

  async function handleImportSnapshot() {
    setSnapStatus(null);
    const trimmed = importJsonText.trim();
    if (!trimmed) {
      setSnapStatus('Paste snapshot JSON or choose a file first.');
      return;
    }
    const trimmedLabel = snapLabel.trim();
    const res = await store.sendCommand({
      type: 'importSnapshotJson',
      json: trimmed,
      ...(trimmedLabel ? { label: trimmedLabel } : {}),
      scrubQueryParams,
      importRules: importRulesOnImport,
      importPreferences: importSettingsOnImport,
    });
    if (res.ok) {
      setImportJsonText('');
      setSnapLabel('');
      setSnapStatus('Imported snapshot into IndexedDB.');
    }
  }

  function handleImportFile(file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_IMPORT_JSON_BYTES) {
      setSnapStatus(`Selected file exceeds maximum size (${MAX_IMPORT_JSON_BYTES} bytes).`);
      return;
    }
    void file
      .text()
      .then((text) => {
        setImportJsonText(text);
        setSnapStatus(null);
      })
      .catch(() => {
        setSnapStatus('Failed to read selected JSON file.');
      });
  }

  return {
    snapLabel,
    setSnapLabel,
    scrubQueryParams,
    toggleScrubQueryParams: () => setScrubQueryParams((v) => !v),
    includeRulesOnExport,
    toggleIncludeRulesOnExport: () => setIncludeRulesOnExport((v) => !v),
    includeSettingsOnExport,
    toggleIncludeSettingsOnExport: () => setIncludeSettingsOnExport((v) => !v),
    exportedJson,
    importJsonText,
    setImportJsonText,
    importRulesOnImport,
    toggleImportRulesOnImport: () => setImportRulesOnImport((v) => !v),
    importSettingsOnImport,
    toggleImportSettingsOnImport: () => setImportSettingsOnImport((v) => !v),
    snapStatus,
    handleSaveManualSnapshot,
    handleExportSnapshot,
    handleImportSnapshot,
    handleImportFile,
  };
}
