import JSZip from "jszip";
import {
  fetchAllCards,
  fetchAllNotesFull,
  type CalendarEvent,
  type Link,
  type Note,
  type Task,
} from "./brain";
import { cardsToMarkdown } from "./study-utils";
import { noteToMarkdown, sanitizeFilename } from "./markdown-utils";
import { agendaToMarkdown, localDate } from "./tasks-utils";
import { buildBrainMap, folderIndex, folderOf } from "./brain-map";

export async function exportVault(links: Link[], tasks: Task[] = [], events: CalendarEvent[] = []) {
  // O conteúdo não fica em memória; busca tudo só na hora de exportar.
  const notes = await fetchAllNotesFull();
  const zip = new JSZip();
  const folder = zip.folder("Segundo Cérebro")!;
  const byId = new Map(notes.map((n) => [n.id, n]));
  const used = new Map<string, number>();
  const fileName = new Map<string, string>();
  for (const n of notes) {
    const base = sanitizeFilename(n.title);
    const c = used.get(base.toLowerCase()) ?? 0;
    used.set(base.toLowerCase(), c + 1);
    fileName.set(n.id, c ? `${base} (${c + 1})` : base);
  }
  for (const n of notes) {
    const linked = links
      .filter(
        (l) => l.status === "aceita" && (l.source_note_id === n.id || l.target_note_id === n.id),
      )
      .map((l) => byId.get(l.source_note_id === n.id ? l.target_note_id : l.source_note_id))
      .filter((x): x is Note => !!x)
      .map((x) => fileName.get(x.id)!);
    folder.file(`${folderOf(n)}/${fileName.get(n.id)}.md`, noteToMarkdown(n, [...new Set(linked)]));
  }
  // Formato "cérebro em pasta": mapa na raiz (lido por Claude, GPT e Codex) e um índice em cada pasta.
  const groups = new Map<string, Note[]>();
  for (const n of notes) groups.set(folderOf(n), [...(groups.get(folderOf(n)) ?? []), n]);
  for (const [name, list] of groups)
    folder.file(
      `${name}/_indice.md`,
      folderIndex(name, list, (id) => fileName.get(id)!),
    );
  folder.file("AGENTS.md", buildBrainMap(notes, links, { folders: true }));
  folder.file("CLAUDE.md", "@AGENTS.md\n\nLeia o AGENTS.md: é o mapa deste segundo cérebro.\n");
  const cards = await fetchAllCards();
  if (cards.length) {
    folder.file(
      "_Flashcards.md",
      cardsToMarkdown(cards, (id) => (id && fileName.get(id)) || null),
    );
  }
  if (tasks.length || events.length) {
    const titleOf = (id: string | null) => (id && fileName.get(id)) || null;
    folder.file("_Agenda.md", agendaToMarkdown(tasks, events, titleOf));
  }
  const blob = await zip.generateAsync({ type: "blob" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `segundo-cerebro-${localDate(new Date().toISOString())}.zip`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
