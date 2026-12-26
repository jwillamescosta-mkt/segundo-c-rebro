import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { generateBriefing } from "./briefing.server";
import { demoteHeadings, END_OF_DAY_HEADING, shortList } from "./briefing-utils";
import { INDEX_TAG } from "./brain-map";
import { CORE_TAG, CORE_TOPICS } from "./core-utils";
import { needsProcessing } from "./capture-utils";
import { writeDailySection } from "./daily-note.server";
import { chatText, runPipeline, todayContext } from "./pipeline.server";
import { runSmartPass } from "./smart.server";
import { addDaysISO, formatDateBR, localDate } from "./tasks-utils";
import {
  AI_LIMIT_MS,
  cleanupReport,
  findDuplicates,
  limitTime,
  LONG_NOTE,
  OLD_OVERDUE_DAYS,
  QUEUE_LIMIT_MS,
  STALE_INDEX_DAYS,
  type Routine,
} from "./routine-utils";

type DB = SupabaseClient<Database>;
const BR = "T00:00:00-03:00";
const MAX_QUEUE = 10;

/** Processa as capturas que chegaram com o app fechado (Atalhos, conector) ou que pararam no meio. */
async function drainQueue(db: DB, userId: string) {
  const { data } = await db
    .from("notes")
    .select("id,status,progress,updated_at")
    .eq("status", "processando")
    .order("created_at")
    .limit(50);
  const waiting = (data ?? []).filter((n) => needsProcessing(n)).slice(0, MAX_QUEUE);
  const deadline = Date.now() + QUEUE_LIMIT_MS;
  let done = 0;
  for (const n of waiting) {
    const left = deadline - Date.now();
    if (left <= 0) break; // o resto fica na fila: o app ou a próxima rotina continua
    try {
      const r = await limitTime(runPipeline(db, userId, n.id, "full"), left);
      if (r.ok) done++;
    } catch (e) {
      console.error("rotina: fila", n.id, e);
    }
  }
  return done;
}

/**
 * Fim do dia, do mais garantido ao mais demorado: pendências no diário (sem IA), fila de capturas,
 * resumo escrito pela IA e, por último, as conexões. Se algo parar no meio, o que veio antes já está salvo.
 */
async function endOfDay(db: DB, userId: string) {
  const today = todayContext();
  const tomorrow = addDaysISO(today.iso, 1);
  const [tasksOpen, tasksDone, events] = await Promise.all([
    db
      .from("tasks")
      .select("text,due_date")
      .eq("done", false)
      .lte("due_date", tomorrow)
      .order("due_date")
      .limit(40),
    db
      .from("tasks")
      .select("text")
      .eq("done", true)
      .gte("created_at", addDaysISO(today.iso, -7) + BR)
      .limit(40),
    db
      .from("events")
      .select("title,starts_at")
      .eq("status", "confirmado")
      .gte("starts_at", today.iso + BR)
      .lte("starts_at", tomorrow + "T23:59:59-03:00")
      .order("starts_at")
      .limit(30),
  ]);
  // Falha de leitura não pode virar "nada pendente" no diário.
  if (tasksOpen.error ?? events.error) throw tasksOpen.error ?? events.error;
  const list = (rows: string[]) => (rows.length ? rows.join("\n") : "(nada)");
  const pending = `### Pendências para amanhã\n${shortList(
    (tasksOpen.data ?? []).map((t) => `- ${t.text} — ${formatDateBR(t.due_date!)}`),
    "Nada com data até amanhã.",
  )}`;
  const noteId = await writeDailySection(db, userId, today.iso, END_OF_DAY_HEADING, pending, {
    keepExisting: true,
  });

  const queued = await drainQueue(db, userId);
  const notes = await db
    .from("notes")
    .select("title,type,summary")
    .neq("type", "diario")
    .gte("created_at", today.iso + BR)
    .order("created_at")
    .limit(60);
  const facts = [
    `CAPTURAS DE HOJE:\n${list((notes.data ?? []).map((n) => `- [[${n.title}]] (${n.type}): ${n.summary ?? ""}`))}`,
    `COMPROMISSOS DE HOJE E AMANHÃ:\n${list((events.data ?? []).map((e) => `- ${e.title} — ${formatDateBR(localDate(e.starts_at))}`))}`,
    `TAREFAS ABERTAS ATÉ AMANHÃ:\n${list((tasksOpen.data ?? []).map((t) => `- ${t.due_date! < today.iso ? "[ATRASADA] " : ""}${t.text} — ${formatDateBR(t.due_date!)}`))}`,
    `TAREFAS CONCLUÍDAS RECENTEMENTE:\n${list((tasksDone.data ?? []).map((t) => `- ${t.text}`))}`,
  ].join("\n\n");
  let error: string | null = null;
  try {
    if (notes.error) throw notes.error;
    const text = (notes.data ?? []).length
      ? demoteHeadings(
          await limitTime(
            chatText(
              `Você é o segundo cérebro pessoal do usuário e fecha o dia dele. Hoje é ${today.human}. Escreva em português do Brasil, em markdown, curto. ` +
                "Use só os dados fornecidos; cite notas com [[Título]] exatamente como aparecem; não invente nada. " +
                "Seções (título ###): 'O que aconteceu' (3 a 6 itens), 'Decisões e aprendizados' (só se houver nas capturas), 'Pendências para amanhã' (tarefas e compromissos, as atrasadas primeiro) e 'Uma ideia' (uma conexão entre as capturas de hoje e o que está aberto).",
              [{ type: "text", text: facts }],
            ),
            AI_LIMIT_MS,
          ),
        )
      : `Nenhuma captura hoje.\n\n${pending}`;
    if (!text.trim()) throw new Error("A IA não respondeu.");
    await writeDailySection(db, userId, today.iso, END_OF_DAY_HEADING, text);
  } catch (e) {
    console.error("rotina: resumo do dia", e);
    error = "O resumo do dia não ficou pronto; as pendências estão no diário.";
  }

  const smart = await runSmartPass(db, userId);
  const result = { noteId, queued, smart: smart.ok ? smart.processed : 0 };
  return error ? { ok: false as const, error, ...result } : { ok: true as const, ...result };
}

/** Faxina de sexta: só aponta o que arrumar, numa nota com caixas. Nada é apagado nem alterado. */
async function cleanup(db: DB, userId: string) {
  const today = todayContext();
  const [all, links, tasks, suggestions] = await Promise.all([
    db.from("notes").select("id,title,type,tags,summary,status,updated_at,content").limit(5000),
    db
      .from("links")
      .select("source_note_id,target_note_id")
      .neq("status", "rejeitada")
      .limit(20000),
    db
      .from("tasks")
      .select("text,due_date")
      .eq("done", false)
      .lt("due_date", addDaysISO(today.iso, -OLD_OVERDUE_DAYS))
      .order("due_date")
      .limit(30),
    db.from("links").select("id", { count: "exact", head: true }).eq("status", "sugerida"),
  ]);
  const notes = (all.data ?? []).filter((n) => !n.tags.includes("faxina"));
  const linked = new Set((links.data ?? []).flatMap((l) => [l.source_note_id, l.target_note_id]));
  const newestByType = new Map<string, string>();
  for (const n of notes)
    if (!n.tags.includes(INDEX_TAG) && n.updated_at > (newestByType.get(n.type) ?? ""))
      newestByType.set(n.type, n.updated_at);
  const staleMs = STALE_INDEX_DAYS * 864e5;
  const md = cleanupReport({
    dateBR: formatDateBR(today.iso),
    duplicates: findDuplicates(notes),
    errors: notes.filter((n) => n.status === "erro"),
    longNoSummary: notes
      .filter((n) => n.type !== "diario" && !n.summary && n.content.length > LONG_NOTE)
      .map((n) => ({ title: n.title, size: n.content.length })),
    staleIndexes: notes.filter((n) => {
      if (!n.tags.includes(INDEX_TAG)) return false;
      const type = n.tags.find((t) => t !== INDEX_TAG) ?? "";
      const newest = newestByType.get(type);
      return !!newest && +new Date(newest) - +new Date(n.updated_at) > staleMs;
    }),
    oldOverdue: (tasks.data ?? []).map((t) => ({ text: t.text, due: formatDateBR(t.due_date!) })),
    missingCore: CORE_TOPICS.filter(
      (t) => !notes.some((n) => n.title === t.title && n.tags.includes(CORE_TAG)),
    ).map((t) => t.title),
    pendingSuggestions: suggestions.count ?? 0,
    orphans: notes.filter((n) => n.type !== "diario" && !linked.has(n.id)).length,
  });
  const title = `Faxina da semana ${formatDateBR(today.iso)}`;
  const { data: existing } = await db.from("notes").select("id").eq("title", title).maybeSingle();
  if (existing) {
    await db.from("notes").update({ content: md }).eq("id", existing.id);
    return { noteId: existing.id };
  }
  const { data, error } = await db
    .from("notes")
    .insert({
      user_id: userId,
      title,
      type: "diario",
      tags: ["faxina"],
      content: md,
      status: "pronta",
      summary: "Pontos para arrumar no cérebro nesta semana.",
      entities: {},
    })
    .select("id")
    .single();
  if (error) throw error;
  // Sem syncWikilinks: a faxina cita muitas notas e viraria um "hub" falso no grafo.
  return { noteId: data.id };
}

/** Roda uma rotina para um usuário (com o cliente da sessão dele, sob RLS). */
export async function runRoutine(db: DB, userId: string, routine: Routine) {
  if (routine === "manha") return generateBriefing(db, userId, "diario");
  if (routine === "fim-do-dia") return endOfDay(db, userId);
  return { ok: true as const, ...(await cleanup(db, userId)) };
}
