/**
 * Cópia no aparelho dos dados já carregados, para o app abrir com eles sem internet.
 * É só uma cópia para ler: o servidor sempre vale mais. Fica num IndexedDB próprio
 * (a caixa de saída das capturas é outro banco e não é tocada daqui).
 */
import {
  dehydrate,
  hydrate,
  type DehydratedState,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { clearBackupsOnSignOut } from "@/lib/draft-backup";

export const DATA_VERSION = 1;
export const MAX_AGE_MS = 30 * 24 * 60 * 60_000;
export const MAX_NOTES = 100;
const SAVE_DELAY_MS = 2_000;
const RESTORE_WAIT_MS = 1_500;
const ERASE_WAIT_MS = 2_000;
/** Momento em que esta página abriu: o que é mais antigo que isso veio do aparelho. */
export const PAGE_START = performance.timeOrigin;

export interface DeviceRecord {
  version: number;
  owner: string;
  savedAt: number;
  data: DehydratedState;
}

/** Onde a cópia mora. Separado para os testes usarem um de mentira. */
export interface DeviceStore {
  read(): Promise<unknown>;
  write(record: DeviceRecord): Promise<void>;
  erase(): Promise<void>;
}

const DB = "segundo-cerebro-dados";
const STORE = "copia";
const KEY = "atual";

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  db.onversionchange = () => db.close();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = t.onabort = () => reject(t.error ?? req.error);
    });
  } finally {
    db.close();
  }
}

export const indexedDbStore: DeviceStore = {
  read: async () =>
    typeof indexedDB === "undefined" ? null : tx<unknown>("readonly", (s) => s.get(KEY)),
  write: async (record) => {
    if (typeof indexedDB !== "undefined") await tx("readwrite", (s) => s.put(record, KEY));
  },
  erase: () =>
    new Promise((resolve) => {
      if (typeof indexedDB === "undefined") return resolve();
      const req = indexedDB.deleteDatabase(DB);
      // Bloqueado por outra aba: o navegador apaga assim que ela fechar o banco.
      req.onsuccess = req.onerror = req.onblocked = () => resolve();
    }),
};

/** Dono da sessão guardada pelo Supabase neste aparelho (mesmo com o acesso vencido). */
export function storedUserId(): string | null {
  try {
    for (const key of Object.keys(localStorage)) {
      if (!/^sb-.+-auth-token$/.test(key)) continue;
      const id = JSON.parse(localStorage.getItem(key) ?? "null")?.user?.id;
      if (typeof id === "string" && id) return id;
    }
  } catch {
    /* armazenamento bloqueado ou valor estranho */
  }
  return null;
}

export function isPersisted(key: QueryKey) {
  const [a, b] = key;
  if (key.length === 1) return a === "notes" || a === "links" || a === "tasks" || a === "events";
  return key.length === 2 && ((a === "cards" && b === "meta") || a === "note");
}

type Stored = DehydratedState["queries"][number];
const updatedAt = (q: Stored) => (q.state.data as { updated_at?: string }).updated_at ?? "";

export function buildRecord(qc: QueryClient, owner: string, now = Date.now()): DeviceRecord {
  const all = dehydrate(qc, {
    // Vale o que já foi lido com sucesso, mesmo que a última tentativa (sem internet) tenha falhado.
    shouldDehydrateQuery: (q) => isPersisted(q.queryKey) && q.state.data != null,
    shouldDehydrateMutation: () => false,
  }).queries.map((q) => ({
    ...q,
    state: {
      ...q.state,
      status: "success" as const,
      fetchStatus: "idle" as const,
      error: null,
      errorUpdatedAt: 0,
      fetchFailureCount: 0,
      fetchFailureReason: null,
      fetchMeta: null,
      isInvalidated: false,
    },
  }));
  // Nota que sumiu de uma lista mais nova que ela foi excluída: não fica no aparelho.
  const list = all.find((q) => q.queryKey.length === 1 && q.queryKey[0] === "notes");
  const ids = list && new Set((list.state.data as { id: string }[]).map((n) => n.id));
  const notes = all
    .filter((q) => q.queryKey[0] === "note")
    .filter(
      (q) =>
        !ids ||
        ids.has(q.queryKey[1] as string) ||
        q.state.dataUpdatedAt > list.state.dataUpdatedAt,
    )
    .sort((a, b) => updatedAt(b).localeCompare(updatedAt(a)))
    .slice(0, MAX_NOTES);
  const queries = [...all.filter((q) => q.queryKey[0] !== "note"), ...notes];
  return { version: DATA_VERSION, owner, savedAt: now, data: { queries, mutations: [] } };
}

/** O registro serve para este dono? Se não (outro dono, velho ou de outro formato), é para apagar. */
export function usableRecord(value: unknown, owner: string, now = Date.now()) {
  const r = value as Partial<DeviceRecord> | null | undefined;
  const ok =
    r?.version === DATA_VERSION &&
    r.owner === owner &&
    typeof r.savedAt === "number" &&
    now - r.savedAt <= MAX_AGE_MS &&
    Array.isArray(r.data?.queries);
  return ok ? (r as DeviceRecord) : null;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function createDeviceData(store: DeviceStore, getOwner: () => string | null) {
  let client: QueryClient | null = null;
  let owner: string | null = null;
  let waited: Promise<void> = Promise.resolve();
  let ready = false;
  let blocked = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop = () => {};
  /** Carimbo do que foi trazido do aparelho, por chave. */
  const restored = new Map<string, number>();
  // Uma operação no banco por vez: nada é gravado depois do apagar.
  let queue: Promise<unknown> = Promise.resolve();
  const run = (fn: () => Promise<void>) => {
    const next = queue.then(fn).catch(() => {});
    queue = next;
    return next;
  };

  async function save() {
    clearTimeout(timer);
    timer = undefined;
    // Só grava se quem está logado ainda é quem carregou estes dados.
    if (!ready || blocked || !client || !owner || getOwner() !== owner) return;
    const record = buildRecord(client, owner);
    if (!record.data.queries.length) return;
    await run(async () => {
      if (!blocked) await store.write(record);
    });
  }

  const schedule = () => {
    timer ??= setTimeout(() => void save(), SAVE_DELAY_MS);
  };

  function watch(qc: QueryClient) {
    const unsubscribe = qc.getQueryCache().subscribe((e) => {
      if (e.type === "updated" && isPersisted(e.query.queryKey)) schedule();
    });
    const onHide = () => void (document.visibilityState === "hidden" && save());
    const onLeave = () => void save();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onLeave);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onLeave);
      clearTimeout(timer);
      timer = undefined;
    };
  }

  /** Traz a cópia para a memória e passa a mantê-la em dia. Espera no máximo 1,5 s. */
  function restore(qc: QueryClient): Promise<void> {
    const who = getOwner();
    if (blocked || !who || (client === qc && owner === who)) return waited;
    stop();
    // Outra conta na mesma página: nada da anterior fica na memória.
    if (owner && owner !== who) client?.removeQueries();
    client = qc;
    owner = who;
    ready = false;
    restored.clear();
    // Sem isso o React Query descarta o que não está na tela, e a cópia encolheria junto.
    for (const key of [["notes"], ["links"], ["tasks"], ["events"], ["cards", "meta"], ["note"]])
      qc.setQueryDefaults(key, { gcTime: Infinity });
    stop = watch(qc);
    const loading = run(async () => {
      const value = await store.read();
      if (value == null || blocked || owner !== who) return;
      const record = usableRecord(value, who);
      if (!record) return store.erase();
      // hydrate não troca dado mais novo e mantém o horário original de cada leitura.
      hydrate(qc, record.data);
      for (const q of record.data.queries)
        if (qc.getQueryState(q.queryKey)?.dataUpdatedAt === q.state.dataUpdatedAt)
          restored.set(q.queryHash, q.state.dataUpdatedAt);
    }).then(() => {
      if (owner !== who) return;
      ready = true;
      schedule();
    });
    waited = Promise.race([loading, wait(RESTORE_WAIT_MS)]);
    return waited;
  }

  /** Ao sair da conta: apaga a cópia e as de rascunho, e não grava mais nada até a página recarregar. */
  async function forget() {
    blocked = true;
    stop();
    clearBackupsOnSignOut();
    await Promise.race([run(() => store.erase()), wait(ERASE_WAIT_MS)]);
  }

  /** Sem sessão neste aparelho (acesso cancelado): a cópia não fica para trás. */
  const drop = () => run(() => store.erase());

  /** Este dado veio do aparelho (ainda não foi lido do servidor desde que a página abriu)? */
  function isDeviceCopy(key: QueryKey, at: number) {
    const hash = JSON.stringify(key);
    return at < PAGE_START || restored.get(hash) === at;
  }

  return { restore, save, forget, drop, isDeviceCopy };
}

const device = createDeviceData(indexedDbStore, storedUserId);
export const restoreDeviceData = device.restore;
export const forgetDevice = device.forget;
export const dropDeviceData = device.drop;
export const isDeviceCopy = device.isDeviceCopy;
