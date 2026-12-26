// Cópia de segurança no aparelho do texto que ainda não chegou ao servidor.
// Todo acesso ao armazenamento é protegido: cheio ou bloqueado nunca atrapalha a edição.

export interface DraftBackup {
  title: string;
  content: string;
  /** Versão do servidor sobre a qual o texto foi escrito. */
  base: { title: string; content: string };
}

const PREFIX = "rascunho-nota:";
let blocked = false;

export function readBackup(id: string): DraftBackup | null {
  try {
    const v = JSON.parse(localStorage.getItem(PREFIX + id) ?? "null") as DraftBackup | null;
    const ok =
      typeof v?.title === "string" &&
      typeof v.content === "string" &&
      typeof v.base?.title === "string" &&
      typeof v.base.content === "string";
    return ok ? v : null;
  } catch {
    return null;
  }
}

export function writeBackup(id: string, value: DraftBackup) {
  if (blocked) return;
  try {
    localStorage.setItem(PREFIX + id, JSON.stringify(value));
  } catch {
    /* sem espaço ou bloqueado: segue sem a cópia */
  }
}

export function removeBackup(id: string) {
  try {
    localStorage.removeItem(PREFIX + id);
  } catch {
    /* armazenamento bloqueado */
  }
}

/** Ao sair da conta: apaga todas as cópias e não grava mais nada até a página recarregar. */
export function clearBackupsOnSignOut() {
  blocked = true;
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX)) localStorage.removeItem(k);
  } catch {
    /* armazenamento bloqueado */
  }
}
