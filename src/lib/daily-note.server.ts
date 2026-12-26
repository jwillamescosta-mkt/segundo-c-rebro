import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { upsertSection } from "./briefing-utils";
import { formatDateBR } from "./tasks-utils";
import { syncWikilinks } from "./wikilink-sync";

type DB = SupabaseClient<Database>;

/** Nota do dia (cria se faltar). */
async function dailyNote(db: DB, userId: string, iso: string) {
  const found = await db.from("notes").select("id,content").eq("daily_date", iso).maybeSingle();
  if (found.error) throw found.error;
  if (found.data) return found.data;
  const { data: created, error } = await db
    .from("notes")
    .insert({
      user_id: userId,
      title: `Diário ${formatDateBR(iso)}`,
      type: "diario",
      daily_date: iso,
      tags: ["diario"],
      content: `# Diário ${formatDateBR(iso)}\n\n`,
      status: "pronta",
      entities: {},
    })
    .select("id,content")
    .single();
  if (error) throw error;
  return created;
}

/**
 * Grava uma seção no diário do dia, sem mexer no resto. Lê o diário na hora de gravar, para não
 * desfazer o que foi escrito enquanto a IA pensava.
 * Com `keepExisting`, uma seção que já está lá fica como está.
 */
export async function writeDailySection(
  db: DB,
  userId: string,
  iso: string,
  heading: string,
  body: string,
  { keepExisting = false } = {},
) {
  const daily = await dailyNote(db, userId, iso);
  if (keepExisting && daily.content.includes(heading)) return daily.id;
  const content = upsertSection(daily.content, heading, body);
  const { error } = await db.from("notes").update({ content }).eq("id", daily.id);
  if (error) throw error;
  await syncWikilinks(db, userId, daily.id, content);
  return daily.id;
}
