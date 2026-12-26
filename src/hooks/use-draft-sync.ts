import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { readBackup, removeBackup, writeBackup, type DraftBackup } from "@/lib/draft-backup";

export interface Draft {
  title: string;
  content: string;
}

interface Options {
  /** Id da nota: liga a cópia de segurança no aparelho e a fila única de salvamento. */
  key?: string;
  delay?: number;
  /** Chamado antes de ir à rede, para a tela já mostrar o texto novo (cache). */
  optimistic?: (d: Draft) => void;
  /** Chamado só na primeira falha de uma sequência. */
  onError?: (e: unknown) => void;
}

type Listener = (ok: boolean, sent: Draft) => void;
type Job = { draft: Draft; save: (d: Draft) => Promise<void>; onError: Options["onError"] };

/** Fila de salvamento de uma nota. Vive fora do componente: sobrevive a sair e voltar. */
interface Queue {
  key: string | undefined;
  sending: Draft | null;
  next: Job | null;
  /** Versão do servidor conhecida; vai junto na cópia de segurança. */
  base: Draft;
  /** Último texto que nós mesmos salvamos com sucesso. */
  confirmed: Draft | null;
  /** Mesma cópia do armazenamento, para quando ele está cheio ou bloqueado. */
  copy: DraftBackup | null;
  failures: number;
  listeners: Set<Listener>;
}

const queues = new Map<string, Queue>();
const RETRY_MS = [3_000, 10_000, 30_000, 60_000];
const same = (a: Draft, b: Draft) => a.title === b.title && a.content === b.content;
const plain = ({ title, content }: Draft): Draft => ({ title, content });

function getQueue(key: string | undefined, server: Draft): Queue {
  const found = key ? queues.get(key) : undefined;
  if (found) return found;
  const q: Queue = {
    key,
    sending: null,
    next: null,
    base: plain(server),
    confirmed: null,
    copy: null,
    failures: 0,
    listeners: new Set(),
  };
  if (key) queues.set(key, q);
  return q;
}

function keepCopy(q: Queue, d: Draft) {
  if (!q.key) return;
  q.copy = { ...plain(d), base: q.base };
  writeBackup(q.key, q.copy);
}

/** Um salvamento por vez; o texto mais novo espera o anterior terminar. */
function send(q: Queue, job: Job) {
  if (q.sending) {
    q.next = same(q.sending, job.draft) ? null : job;
    return;
  }
  void run(q, job);
}

async function run(q: Queue, job: Job) {
  const d = job.draft;
  q.sending = d;
  let ok = true;
  try {
    await job.save(d);
    q.base = q.confirmed = d;
    q.failures = 0;
    if (q.next) {
      // Ainda há texto mais novo: a cópia passa a partir do que acabou de ser salvo.
      if (q.copy) keepCopy(q, q.next.draft);
    } else if (q.key) {
      q.copy = null;
      removeBackup(q.key);
    }
  } catch (e) {
    ok = false;
    keepCopy(q, q.next?.draft ?? d);
    if (++q.failures === 1) job.onError?.(e);
  }
  q.listeners.forEach((l) => l(ok, d));
  q.sending = null;
  const next = q.next;
  q.next = null;
  if (next) void run(q, next);
}

/**
 * Rascunho de uma nota com salvamento automático (debounce) que não briga com quem está digitando.
 * - Só marca "salvo" se o texto não mudou enquanto o salvamento estava em andamento.
 * - Versões que chegam do servidor (cache, tempo real, IA) só substituem o rascunho quando não há
 *   nada pendente; o eco do próprio salvamento é ignorado. Assim o cursor não pula nem some letra.
 * - Salva na hora ao sair da nota ou esconder o app, tenta de novo após falha e guarda uma cópia
 *   no aparelho enquanto o texto não chega ao servidor.
 */
export function useDraftSync(
  server: Draft,
  save: (d: Draft) => Promise<void>,
  options: Options = {},
) {
  const { key, delay = 900 } = options;
  const [draft, setDraft] = useState<Draft>(server);
  const latest = useRef(draft);
  latest.current = draft;
  const dirty = useRef(false);
  const saveRef = useRef(save);
  saveRef.current = save;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [queue] = useState(() => getQueue(key, server));
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);
  const retry = useRef<ReturnType<typeof setTimeout>>(undefined);

  const saveNow = () => {
    if (!dirty.current) return;
    clearTimeout(debounce.current);
    clearTimeout(retry.current);
    const d = plain(latest.current);
    optionsRef.current.optimistic?.(d);
    send(queue, { draft: d, save: saveRef.current, onError: optionsRef.current.onError });
  };

  const replace = (d: Draft) => {
    dirty.current = true;
    latest.current = d;
    setDraft(d);
  };

  // Ciclo de vida: recupera a cópia ao abrir e salva na hora ao sair.
  useEffect(() => {
    let conflict: string | number | undefined;
    const listener: Listener = (ok, sent) => {
      if (ok) {
        if (conflict !== undefined) toast.dismiss(conflict);
        clearTimeout(retry.current);
        if (!queue.next && same(latest.current, sent)) dirty.current = false;
      } else if (dirty.current) {
        keepCopy(queue, latest.current);
        clearTimeout(retry.current);
        retry.current = setTimeout(
          saveNow,
          RETRY_MS[Math.min(queue.failures, RETRY_MS.length) - 1],
        );
      }
    };
    queue.listeners.add(listener);

    const copy = key && !dirty.current ? (readBackup(key) ?? queue.copy) : null;
    if (copy) {
      const text = plain(copy);
      const unchanged = [copy.base, text, queue.confirmed].some((v) => v && same(v, server));
      if (unchanged) {
        queue.base = copy.base;
        replace(text);
        saveNow();
      } else {
        queue.base = plain(server);
        conflict = toast("Há um texto não salvo neste aparelho, mas a nota mudou depois.", {
          duration: Infinity,
          position: "top-center", // embaixo cobriria o menu do celular
          closeButton: true,
          action: { label: "Recuperar", onClick: () => replace(text) },
        });
      }
    }

    const flush = () => {
      if (!dirty.current) return;
      keepCopy(queue, latest.current);
      saveNow();
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    window.addEventListener("online", saveNow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("online", saveNow);
      document.removeEventListener("visibilitychange", onVisibility);
      queue.listeners.delete(listener);
      if (conflict !== undefined) toast.dismiss(conflict);
      flush();
      clearTimeout(debounce.current);
      clearTimeout(retry.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Adota a versão do servidor só quando o usuário não tem alterações pendentes.
  useEffect(() => {
    if (dirty.current) return;
    if (!queue.sending) queue.base = plain(server);
    const cur = latest.current;
    if (!same(cur, server)) setDraft(server);
  }, [server.title, server.content]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!dirty.current) return;
    debounce.current = setTimeout(saveNow, delay);
    return () => clearTimeout(debounce.current);
  }, [draft, delay]); // eslint-disable-line react-hooks/exhaustive-deps

  const edit = (patch: Partial<Draft>) => replace({ ...latest.current, ...patch });
  return { draft, edit };
}
