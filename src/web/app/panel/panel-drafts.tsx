"use client";

import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ComponentProps, type ReactNode, type SetStateAction,
} from "react";
import { PanelNotice } from "./panel-notice";

// Keep failed writes (including deletions) authoritative for this tab.
const fallback = new Map<string, string | null>();
const Scope = createContext<{ prefix: string; memory: Map<string, unknown>; warn: () => void } | null>(null);

export function DraftScope({ owner, branch, children }: { owner: string; branch: string; children: ReactNode }) {
  const [failed, setFailed] = useState(false);
  const scope = useMemo(() => ({
    prefix: `bilsoft:drafts:v1:${owner}:${branch}:`,
    memory: new Map<string, unknown>(),
    warn: () => setFailed(true),
  }), [owner, branch]);
  return <Scope.Provider value={scope}>
    {children}
    {failed && <PanelNotice role="alert" guidance="Tarayıcıda depolamaya izin verin veya yer açın. Sayfayı yenilemeden önce girişlerinizi kopyalayın.">
      Taslak bu sekmede tutuluyor. Sayfa yenilenirse son değişiklikler kaybolabilir.
    </PanelNotice>}
  </Scope.Provider>;
}

function read(key: string) {
  if (fallback.has(key)) return fallback.get(key) ?? null;
  try { return localStorage.getItem(key); } catch { return null; }
}

// Snapshot at mount. Another tab must never change a pending amount under the cashier's cursor.
function draftStore<T>(key: string, initial: T, valid: ((value: T) => boolean) | undefined, warn: () => void) {
  const raw = read(key);
  let value = initial;
  if (raw !== null) {
    try {
      const saved = JSON.parse(raw);
      if (valid ? valid(saved) : saved != null && typeof saved === typeof initial) value = saved;
    } catch { /* A damaged entry should not prevent opening a page. */ }
  }
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set(next: SetStateAction<T>) {
      value = typeof next === "function" ? (next as (old: T) => T)(value) : next;
      const encoded = value == null ? null : JSON.stringify(value);
      try {
        if (encoded === null) localStorage.removeItem(key);
        else localStorage.setItem(key, encoded);
        fallback.delete(key);
      } catch {
        fallback.set(key, encoded);
        warn();
      }
      listeners.forEach(listener => listener());
    },
  };
}

export function useDraftState<T>(name: string, initial: T, valid?: (value: T) => boolean) {
  const scope = useContext(Scope);
  if (!scope) throw new Error("DraftScope missing");
  // Like useState, sample the initial value only when entering a new record.
  const store = useMemo(() => draftStore(scope.prefix + name, initial, valid, scope.warn),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, name]);
  return [useSyncExternalStore(store.subscribe, store.get, store.get), store.set] as const;
}

// Files and billing identities stay in the authenticated panel's memory only.
export function usePrivateDraft<T>(name: string) {
  const scope = useContext(Scope);
  if (!scope) throw new Error("DraftScope missing");
  const [entry, setEntry] = useState(() => ({ name, value: scope.memory.get(name) as T | undefined }));
  if (entry.name !== name) setEntry({ name, value: scope.memory.get(name) as T | undefined });
  const save = useCallback((next: T | undefined) => {
    if (next === undefined) scope.memory.delete(name);
    else scope.memory.set(name, next);
    setEntry({ name, value: next });
  }, [scope, name]);
  return [entry.value, save] as const;
}

type Fields = Record<string, string>;
type DraftProps = ComponentProps<"form"> & { draftKey: string; fields: string };
export function DraftForm({ draftKey, fields, ref, ...props }: DraftProps) {
  const [saved, save] = useDraftState<Fields | undefined>("form." + draftKey, undefined,
    data => !!data && typeof data === "object" && Object.values(data).every(v => typeof v === "string"));
  const form = useRef<HTMLFormElement | null>(null);
  const attach = useCallback((node: HTMLFormElement | null) => {
    form.current = node;
    if (typeof ref === "function") return ref(node);
    if (ref) ref.current = node;
  }, [ref]);

  function eligible(field: Element): field is HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement {
    return (field instanceof HTMLSelectElement || field instanceof HTMLTextAreaElement ||
      (field instanceof HTMLInputElement && ["text", "number", "date"].includes(field.type))) &&
      fields.split(" ").includes(field.name.replace(/-\d+$/, "-*"));
  }

  // Options can arrive after the form mounts. Never dispatch a synthetic submit or change.
  useLayoutEffect(() => {
    if (!form.current || !saved) return;
    for (const field of Array.from(form.current.elements)) {
      if (!eligible(field) || !Object.hasOwn(saved, field.name)) continue;
      const value = saved[field.name];
      if (field instanceof HTMLSelectElement && !Array.from(field.options).some(o => o.value === value)) continue;
      if (field.value !== value) field.value = value;
    }
  });
  return <form {...props} key={draftKey} ref={attach} onReset={() => save(undefined)}
    onChangeCapture={({ target }) => {
      if (eligible(target)) save(old => ({ ...old, [target.name]: target.value }));
    }} />;
}
