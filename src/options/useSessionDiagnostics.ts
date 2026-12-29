import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildDiagnosticExportPayload,
  formatDiagnosticsJson,
  sanitizeExtensionVersion,
  type DiagnosticRecord,
} from '../core/diagnostics';
import type { WorkspaceClientStore } from '../ui/client-store';

export function useSessionDiagnostics(store: WorkspaceClientStore, isTreeTabActive: boolean) {
  const [diagnosticRecords, setDiagnosticRecords] = useState<DiagnosticRecord[]>([]);
  const [diagPreviewOpen, setDiagPreviewOpen] = useState(false);
  const [diagPreviewJson, setDiagPreviewJson] = useState('');
  const [diagStatus, setDiagStatus] = useState<string | null>(null);
  const diagnosticRecordsRef = useRef<DiagnosticRecord[]>([]);
  const mountedRef = useRef(true);
  const diagReqSeqRef = useRef(0);

  const extensionVersion = useMemo(
    () => sanitizeExtensionVersion(store.getExtensionVersion()),
    [store],
  );
  const diagnosticErrorCount = useMemo(
    () => diagnosticRecords.reduce((sum, rec) => sum + (rec.outcome === 'error' ? 1 : 0), 0),
    [diagnosticRecords],
  );
  const recentDiagnostics = useMemo(
    () => [...diagnosticRecords].reverse().slice(0, 25),
    [diagnosticRecords],
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    diagnosticRecordsRef.current = diagnosticRecords;
  }, [diagnosticRecords]);

  useEffect(() => {
    if (!isTreeTabActive) return;
    let cancelled = false;
    const reqId = ++diagReqSeqRef.current;
    void store.getDiagnostics().then((fresh) => {
      if (cancelled || !mountedRef.current || reqId !== diagReqSeqRef.current) return;
      if (fresh.length === 0 && diagnosticRecordsRef.current.length === 0) return;
      setDiagnosticRecords(fresh);
      setDiagPreviewJson(
        formatDiagnosticsJson(
          buildDiagnosticExportPayload({
            records: fresh,
            extensionVersion: store.getExtensionVersion(),
            nowMs: Date.now(),
          }),
        ),
      );
    });
    return () => {
      cancelled = true;
    };
  }, [isTreeTabActive, store]);

  function buildDiagnosticsJsonFrom(records: DiagnosticRecord[]): string {
    return formatDiagnosticsJson(
      buildDiagnosticExportPayload({
        records,
        extensionVersion: store.getExtensionVersion(),
        nowMs: Date.now(),
      }),
    );
  }

  async function handleRefreshDiagnostics() {
    const reqId = ++diagReqSeqRef.current;
    const fresh = await store.getDiagnostics();
    if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
    setDiagnosticRecords(fresh);
    setDiagPreviewJson(buildDiagnosticsJsonFrom(fresh));
    setDiagStatus(`Refreshed ${fresh.length} diagnostic events from storage.session.`);
  }

  async function handleCopyDiagnostics() {
    const reqId = ++diagReqSeqRef.current;
    const fresh = await store.getDiagnostics();
    if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
    const json = buildDiagnosticsJsonFrom(fresh);
    setDiagnosticRecords(fresh);
    setDiagPreviewJson(json);
    const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
    if (!clipboard?.writeText) {
      setDiagPreviewOpen(true);
      setDiagStatus('Clipboard unavailable — copy the JSON from the preview below.');
      return;
    }
    try {
      await clipboard.writeText(json);
      if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
      setDiagStatus(`Copied ${fresh.length} diagnostic events (zero URLs or titles).`);
    } catch {
      if (!mountedRef.current || reqId !== diagReqSeqRef.current) return;
      setDiagPreviewOpen(true);
      setDiagStatus('Clipboard unavailable — copy the JSON from the preview below.');
    }
  }

  function handleToggleDiagPreview() {
    const nextOpen = !diagPreviewOpen;
    if (nextOpen && !diagPreviewJson) {
      setDiagPreviewJson(buildDiagnosticsJsonFrom(diagnosticRecords));
    }
    setDiagPreviewOpen(nextOpen);
  }

  return {
    diagnosticRecords,
    diagnosticErrorCount,
    recentDiagnostics,
    extensionVersion,
    diagPreviewOpen,
    diagPreviewJson,
    diagStatus,
    handleRefreshDiagnostics,
    handleCopyDiagnostics,
    handleToggleDiagPreview,
  };
}
