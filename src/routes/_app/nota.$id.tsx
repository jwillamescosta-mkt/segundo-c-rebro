import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Loader2, Pin, RefreshCw, Sparkles, Trash2, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  deleteNote,
  noteQuery,
  renameWikilinks,
  saveNoteContent,
  signedUrl,
  splitChildren,
  undoSplit,
  updateNote,
  type Note,
} from "@/lib/brain";
import { useApp, useBrain } from "@/components/brain/app-context";
import { Markdown } from "@/components/brain/Markdown";
import { useDraftSync } from "@/hooks/use-draft-sync";
import { withTimeout } from "@/lib/capture-client";
import { readBackup } from "@/lib/draft-backup";
import { isDeviceCopy } from "@/lib/offline-data";
import { GenerateCardsButton } from "@/components/brain/GenerateCardsButton";
import { ExpressButton } from "@/components/brain/ExpressButton";
import { TypeIcon } from "@/components/brain/type-meta";
import { typeLabel } from "@/lib/markdown-utils";
import { CORE_TAG, isCoreNote } from "@/lib/core-utils";
import { localDate } from "@/lib/tasks-utils";

export const Route = createFileRoute("/_app/nota/$id")({
  head: () => ({
    meta: [
      { title: "Nota — Segundo Cérebro" },
      { name: "description", content: "Nota do seu segundo cérebro." },
    ],
  }),
  component: NotePage,
});

function NotePage() {
  const { id } = Route.useParams();
  return <NoteGate key={id} id={id} />;
}

/** Uma leitura mais velha que isto, ao abrir a nota, é confirmada no servidor antes de editar. */
const EDITABLE_AGE_MS = 5 * 60_000;

function subscribeOnline(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/**
 * Decide o que mostrar. O editor só abre com texto lido do servidor: editar uma cópia velha do
 * aparelho apagaria o que foi escrito depois em outro lugar.
 */
export function NoteGate({ id }: { id: string }) {
  const full = useQuery(noteQuery(id));
  const note = full.data;
  const online = useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
  const [openedAt] = useState(() => Date.now());
  const offline = !online || full.fetchStatus === "paused";

  if (note === null)
    return (
      <div className="p-8 text-sm text-muted-foreground">
        Nota não encontrada.{" "}
        <Link to="/inicio" className="text-primary">
          Voltar
        </Link>
      </div>
    );
  if (note === undefined) {
    if (!offline && !full.isError && full.failureCount === 0)
      return (
        <div className="p-8">
          <Loader2 className="size-4 animate-spin" />
        </div>
      );
    const unsent = readBackup(id);
    return (
      <div className="mx-auto max-w-4xl p-4 text-sm md:p-8">
        <p className="mb-3 text-muted-foreground">
          Esta nota ainda não está neste aparelho. Abra uma vez com internet.
        </p>
        <Button variant="outline" className="h-11" onClick={() => void full.refetch()}>
          Tentar de novo
        </Button>
        {unsent && (
          <div className="mt-6">
            <p className="mb-2 font-medium">Texto seu que ainda não foi enviado:</p>
            <Markdown content={unsent.content} />
          </div>
        )}
      </div>
    );
  }
  const fresh =
    !isDeviceCopy(noteQuery(id).queryKey, full.dataUpdatedAt) &&
    full.dataUpdatedAt >= openedAt - EDITABLE_AGE_MS;
  if (fresh) return <NoteEditor key={note.id} note={note} />;
  return <DeviceCopy note={note} failed={offline || full.isError || full.failureCount > 0} />;
}

/** Só leitura: a cópia deste aparelho, enquanto o servidor não responde. */
function DeviceCopy({ note, failed }: { note: Note; failed: boolean }) {
  const backup = readBackup(note.id);
  const unsent =
    backup && (backup.title !== note.title || backup.content !== note.content) ? backup : null;
  const shown = unsent ?? note;
  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      {failed && (
        <div
          role="status"
          className="mb-4 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm"
        >
          Sem internet. Esta é a cópia deste aparelho: dá para ler, e a edição volta com a conexão.
        </div>
      )}
      <div className="mb-3 flex items-center gap-2 text-xs text-muted-foreground">
        <TypeIcon type={note.type} /> {typeLabel(note.type)}
      </div>
      <h1 className="mb-2 text-2xl font-semibold">{shown.title}</h1>
      {unsent && <p className="mb-2 text-sm text-primary">Este texto seu ainda não foi enviado.</p>}
      {note.summary && (
        <p className="mb-4 border-l-2 border-primary pl-3 text-sm text-muted-foreground">
          {note.summary}
        </p>
      )}
      <Markdown content={shown.content || "*Nota vazia.*"} />
    </div>
  );
}

function Attachment({ note }: { note: Note }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (note.attachment_path)
      signedUrl(note.attachment_path)
        .then(setUrl)
        .catch(() => setUrl(null));
  }, [note.attachment_path]);
  if (note.source_kind === "link" && note.source_url)
    return (
      <a
        href={note.source_url}
        target="_blank"
        rel="noreferrer noopener"
        className="mb-4 block overflow-hidden rounded-lg border bg-panel"
      >
        {note.og_image && (
          <img src={note.og_image} alt="" className="max-h-56 w-full object-cover" />
        )}
        <p className="truncate px-3 py-2 font-mono text-xs text-muted-foreground">
          {note.source_url}
        </p>
      </a>
    );
  if (!url) return null;
  if (note.source_kind === "imagem")
    return <img src={url} alt="" className="mb-4 max-h-96 rounded-lg border" />;
  if (note.source_kind === "audio") return <audio controls src={url} className="mb-4 w-full" />;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="mb-4 inline-block text-sm text-primary"
    >
      Abrir arquivo original
    </a>
  );
}

function NoteEditor({ note }: { note: Note }) {
  const { notes } = useBrain();
  const { runProcess } = useApp();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { draft, edit, recover } = useDraftSync(
    { title: note.title, content: note.content },
    async (d) => {
      // Um envio travado não pode segurar os próximos: depois de 30 s conta como falha e tenta de novo.
      await withTimeout(saveNoteContent(note, d), 30_000, "salvar a nota");
      qc.invalidateQueries({ queryKey: ["links"] });
      qc.invalidateQueries({ queryKey: ["notes"] });
    },
    {
      key: note.id,
      optimistic: (d) => {
        // Uma leitura que começou antes traria o texto antigo de volta.
        void qc.cancelQueries({ queryKey: ["note", note.id] });
        qc.setQueryData<Note | null>(["note", note.id], (old) => (old ? { ...old, ...d } : old));
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : "Falha ao salvar."),
    },
  );
  const { title, content } = draft;
  const titleAtFocus = useRef<string | null>(null);
  const [mode, setMode] = useState<"editar" | "dividir" | "ler">("ler");
  const [ac, setAc] = useState<{ q: string; i: number } | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);

  const suggestions = ac
    ? notes
        .filter((n) => n.id !== note.id && n.title.toLowerCase().includes(ac.q.toLowerCase()))
        .slice(0, 8)
    : [];

  function onChange(v: string) {
    edit({ content: v });
    const pos = ta.current?.selectionStart ?? v.length;
    const m = v.slice(0, pos).match(/\[\[([^\]\n]*)$/);
    setAc(m ? { q: m[1] ?? "", i: 0 } : null);
  }
  function insert(t: string) {
    const el = ta.current;
    if (!el) return;
    const pos = el.selectionStart;
    const before = content.slice(0, pos).replace(/\[\[([^\]\n]*)$/, `[[${t}]]`);
    const after = content.slice(pos).replace(/^\]\]/, "");
    onChange(before + after);
    setAc(null);
    requestAnimationFrame(() => {
      el.focus();
      el.selectionStart = el.selectionEnd = before.length;
    });
  }

  const points = splitChildren(notes, note.id);
  const captures =
    note.type === "diario" && note.daily_date
      ? notes.filter((n) => n.id !== note.id && localDate(n.created_at) === note.daily_date)
      : [];

  return (
    <div className="mx-auto max-w-4xl p-4 md:p-8">
      <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <TypeIcon type={note.type} /> {typeLabel(note.type)}
        {isCoreNote(note) && (
          <span
            className="rounded-full border border-primary/40 bg-primary/10 px-1.5 text-[10px] font-medium text-primary"
            title="Lida pela IA antes de qualquer tarefa"
          >
            núcleo
          </span>
        )}
        {note.status === "processando" && (
          <span className="flex animate-pulse-soft items-center gap-1 text-primary">
            <Sparkles className="size-3" /> {note.progress ?? "Processando…"}
          </span>
        )}
        <div className="ml-auto flex gap-1">
          {(["editar", "dividir", "ler"] as const).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={cn(
                "rounded px-2 py-0.5 capitalize",
                mode === m ? "bg-secondary text-foreground" : "hover:text-foreground",
              )}
            >
              {m}
            </button>
          ))}
          <button
            title="Fixar"
            onClick={() =>
              updateNote(note.id, { pinned: !note.pinned }).then(() => {
                qc.invalidateQueries({ queryKey: ["notes"] });
                qc.invalidateQueries({ queryKey: ["note", note.id] });
              })
            }
            className={cn("rounded p-1 hover:bg-secondary", note.pinned && "text-primary")}
          >
            <Pin className="size-3.5" />
          </button>
          <button
            title={
              note.tags.includes(CORE_TAG)
                ? "Tirar do núcleo"
                : "Pôr no núcleo (a IA lê esta nota antes de qualquer tarefa)"
            }
            onClick={() =>
              updateNote(note.id, {
                tags: note.tags.includes(CORE_TAG)
                  ? note.tags.filter((t) => t !== CORE_TAG)
                  : [...note.tags, CORE_TAG],
              }).then(() => {
                qc.invalidateQueries({ queryKey: ["notes"] });
                qc.invalidateQueries({ queryKey: ["note", note.id] });
              })
            }
            className={cn(
              "rounded p-1 hover:bg-secondary",
              note.tags.includes(CORE_TAG) && "text-primary",
            )}
          >
            <Sparkles className="size-3.5" />
          </button>
          {note.status === "pronta" && <ExpressButton noteId={note.id} />}
          <GenerateCardsButton noteId={note.id} />
          <Button
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-2 text-xs"
            disabled={note.status === "processando"}
            onClick={() => runProcess(note.id, "reanalyze")}
          >
            <RefreshCw className="size-3" /> Reanalisar com IA
          </Button>
          <button
            title="Excluir"
            onClick={async () => {
              if (!confirm("Excluir esta nota?")) return;
              try {
                await deleteNote(note);
              } catch {
                toast.error("Não consegui excluir a nota. Tente de novo.");
                return;
              }
              qc.invalidateQueries({ queryKey: ["notes"] });
              navigate({ to: "/inicio" });
            }}
            className="rounded p-1 hover:bg-secondary hover:text-destructive"
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>
      {note.status === "erro" && (
        <div className="mb-4 flex items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm">
          <AlertCircle className="size-4 text-destructive" />{" "}
          {note.error_message ?? "Falha ao processar."}
          <Button
            size="sm"
            variant="outline"
            className="ml-auto h-7"
            onClick={() => runProcess(note.id, "full")}
          >
            Tentar de novo
          </Button>
        </div>
      )}
      {recover && (
        <div
          role="status"
          className="mb-4 flex items-center gap-3 rounded-md border border-primary/40 bg-primary/10 px-3 py-2 text-sm"
        >
          <span>
            Há um texto não salvo neste aparelho, mas a nota mudou depois. Recuperar troca o texto
            abaixo por ele.
          </span>
          <Button size="sm" variant="outline" className="ml-auto h-11 shrink-0" onClick={recover}>
            Recuperar
          </Button>
        </div>
      )}
      {points.length > 0 && (
        <div className="mb-4 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
          <div className="flex items-center gap-2">
            <Sparkles className="size-3.5 text-primary" />
            <span className="font-medium">A IA separou esta captura em {points.length} pontos</span>
            <button
              onClick={async () => {
                if (
                  !confirm(
                    `Desfazer a separação? Os ${points.length} pontos serão apagados. Esta captura continua como está.`,
                  )
                )
                  return;
                try {
                  await undoSplit(note.id);
                  qc.invalidateQueries({ queryKey: ["notes"] });
                  qc.invalidateQueries({ queryKey: ["links"] });
                  toast.success("Separação desfeita.");
                } catch (e) {
                  toast.error(e instanceof Error ? e.message : "Não foi possível desfazer.");
                }
              }}
              className="ml-auto flex items-center gap-1 rounded px-2 py-0.5 text-xs text-muted-foreground hover:bg-secondary hover:text-destructive"
            >
              <Undo2 className="size-3" /> Desfazer
            </button>
          </div>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {points.map((p) => (
              <li key={p.id}>
                <Link
                  to="/nota/$id"
                  params={{ id: p.id }}
                  className="flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-xs hover:border-primary hover:text-primary"
                >
                  <TypeIcon type={p.type} /> {p.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <input
        value={title}
        aria-label="Título"
        onFocus={() => (titleAtFocus.current = title)}
        onChange={(e) => edit({ title: e.target.value })}
        onBlur={() => {
          const before = titleAtFocus.current;
          if (!before || before.trim() === title.trim() || !title.trim()) return;
          renameWikilinks(note.id, before, title)
            .then((n) => {
              if (!n) return;
              toast.success(
                `${n} nota${n > 1 ? "s" : ""} com [[${before.trim()}]] passou a apontar para o novo título.`,
              );
              qc.invalidateQueries({ queryKey: ["notes"] });
            })
            .catch(() => toast.error("Não consegui atualizar os links das outras notas."));
        }}
        className="mb-2 w-full bg-transparent text-2xl font-semibold outline-none"
      />
      {note.summary && (
        <p className="mb-4 border-l-2 border-primary pl-3 text-sm text-muted-foreground">
          {note.summary}
        </p>
      )}
      <Attachment note={note} />
      <div className={cn("grid gap-4", mode === "dividir" && "md:grid-cols-2")}>
        {mode !== "ler" && (
          <div className="relative">
            <textarea
              ref={ta}
              value={content}
              onChange={(e) => onChange(e.target.value)}
              onKeyDown={(e) => {
                if (!ac || !suggestions.length) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setAc({ ...ac, i: (ac.i + 1) % suggestions.length });
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setAc({ ...ac, i: (ac.i - 1 + suggestions.length) % suggestions.length });
                } else if (e.key === "Enter" || e.key === "Tab") {
                  e.preventDefault();
                  const selected = suggestions[ac.i];
                  if (selected) insert(selected.title);
                } else if (e.key === "Escape") setAc(null);
              }}
              className="min-h-[60vh] w-full resize-none rounded-md border bg-panel p-3 font-mono text-sm leading-relaxed outline-none focus:border-primary"
            />
            {ac && suggestions.length > 0 && (
              <div className="absolute left-2 right-2 top-2 z-10 rounded-md border bg-popover p-1 shadow-lg">
                <p className="px-2 py-1 text-[10px] uppercase text-muted-foreground">Ligar a…</p>
                {suggestions.map((s, i) => (
                  <button
                    key={s.id}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      insert(s.title);
                    }}
                    className={cn(
                      "flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm",
                      i === ac.i && "bg-accent",
                    )}
                  >
                    <TypeIcon type={s.type} />
                    {s.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {mode !== "editar" && (
          <div onDoubleClick={() => setMode("dividir")}>
            <Markdown content={content || "*Nota vazia — clique duas vezes para editar.*"} />
          </div>
        )}
      </div>
      {note.type === "diario" && (
        <section className="mt-8 border-t pt-4">
          <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
            Capturas do dia
          </h2>
          {captures.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nada capturado hoje ainda.</p>
          ) : (
            <ul className="space-y-1">
              {captures.map((n) => (
                <li key={n.id}>
                  <Link
                    to="/nota/$id"
                    params={{ id: n.id }}
                    className="flex items-center gap-2 text-sm hover:text-primary"
                  >
                    <TypeIcon type={n.type} />
                    {n.title}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
