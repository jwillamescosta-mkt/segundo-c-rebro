/** O que o app precisa para abrir sem internet: o service worker e a regra de quem pode entrar. */
import { storedUserId } from "@/lib/offline-data";

const SESSION_WAIT_MS = 4_000;

interface SessionResult {
  data: { session: unknown };
  error?: { name?: string } | null;
}

/**
 * Pode abrir as páginas do app? Sem rede e com o acesso vencido, o Supabase insiste por até 30 s e
 * responde "sem sessão"; se há sessão guardada neste aparelho, a pessoa entra para ler a cópia.
 * Um "sem sessão" de verdade continua indo para a tela de entrada.
 */
export async function canEnter(
  getSession: () => Promise<SessionResult>,
  userId: () => string | null = storedUserId,
  online: () => boolean = () => navigator.onLine,
): Promise<boolean> {
  // Lido antes: o Supabase apaga a sessão guardada quando ela não vale mais.
  const stored = userId() !== null;
  if (stored && !online()) return true;
  const answer = getSession().then(
    ({ data, error }) =>
      !!data.session || (error?.name === "AuthRetryableFetchError" && userId() !== null),
    () => userId() !== null,
  );
  if (!stored) return answer;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(true), SESSION_WAIT_MS);
  });
  try {
    return await Promise.race([answer, slow]);
  } finally {
    clearTimeout(timer);
  }
}

let registered = false;

/** Liga o service worker (só no app publicado e fora da prévia do editor, que é um quadro). */
export function registerOfflineApp(production: boolean = import.meta.env.PROD) {
  if (registered || !production) return;
  try {
    if (!("serviceWorker" in navigator) || window.self !== window.top) return;
    registered = true;
    navigator.serviceWorker
      .register("/sw.js")
      .then(() => navigator.serviceWorker.ready)
      .then((r) => r.active?.postMessage("atualizar"))
      .catch(() => {});
  } catch {
    /* sem service worker o app funciona como antes */
  }
}
