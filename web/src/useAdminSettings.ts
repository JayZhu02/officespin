import { useCallback, useEffect, useState } from "react";
import { adminApi } from "./api";
import type { AdminSettingsResponse } from "./types";

export interface AdminSettingsState {
  data: AdminSettingsResponse | null;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  replaceData: (data: AdminSettingsResponse) => void;
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : "无法读取管理设置";
}

export function useAdminSettings(): AdminSettingsState {
  const [data, setData] = useState<AdminSettingsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const response = await adminApi.getSettings(signal);
      setData(response);
    } catch (reason) {
      if (reason instanceof DOMException && reason.name === "AbortError") return;
      setError(errorMessage(reason));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  return {
    data,
    loading,
    error,
    reload: () => load(),
    replaceData: setData,
  };
}
