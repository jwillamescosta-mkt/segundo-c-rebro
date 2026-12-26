import { beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({ generate: vi.fn(), calls: [] as string[] }));
vi.mock("@lovable.dev/ai-gateway", () => ({
  generateChatCompletion: ai.generate,
  GatewayError: class extends Error {},
}));
vi.mock("@/lib/wikilink-sync", () => ({ syncWikilinks: vi.fn(async () => {}) }));
vi.mock("@/lib/core-context.server", () => ({ coreContext: vi.fn(async () => "") }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      delete: () => ({ eq: async () => (ai.calls.push("nota"), { error: dbError.note }) }),
    }),
    storage: {
      from: () => ({ remove: async () => (ai.calls.push("anexo"), { error: dbError.file }) }),
    },
  },
}));
const dbError = vi.hoisted(() => ({ note: null as Error | null, file: null as Error | null }));

import { deleteNote } from "@/lib/brain";
import { goalPace } from "@/lib/goals-utils";
import { runPipeline } from "@/lib/pipeline.server";
import { localDate, newTasksOnly } from "@/lib/tasks-utils";

type Row = Record<string, unknown>;

/** Banco falso: guarda as tarefas, anota o que foi feito em cada tabela e simula erros. */
function fakeDb(tasks: Row[], fail: { read?: boolean; insert?: boolean } = {}) {
  const ops: string[] = [];
  const noteUpdates: Row[] = [];
  const note = {
    id: "n1",
    title: "Reunião",
    content: "texto",
    type: "ideia",
    tags: [],
    entities: {},
    source_kind: "texto",
  };
  const query = (table: string) => {
    let op = "select";
    const q = {
      select: () => q,
      eq: () => q,
      single: async () => ({ data: note, error: null }),
      delete: () => ((op = "delete"), ops.push(`delete:${table}`), q),
      update: (row: Row) => {
        op = "update";
        ops.push(`update:${table}`);
        if (table === "notes") noteUpdates.push(row);
        return q;
      },
      insert: async (rows: Row[]) => {
        if (table === "tasks" && fail.insert) return { error: { message: "falhou" } };
        if (table === "tasks") tasks.push(...rows);
        return { error: null };
      },
      then: (ok: (v: unknown) => unknown) => {
        const failed = table === "tasks" && op === "select" && fail.read;
        return ok({
          data: failed ? null : table === "tasks" ? [...tasks] : [],
          error: failed ? { message: "x" } : null,
        });
      },
    };
    return q;
  };
  return { db: { from: query } as never, ops, noteUpdates, tasks };
}

const aiReturns = (tasks: Row[]) =>
  ai.generate.mockResolvedValue({
    choices: [
      {
        message: {
          content: JSON.stringify({
            title: "Reunião",
            summary: "s",
            type: "ideia",
            tags: [],
            tasks,
            entities: {},
          }),
        },
      },
    ],
  });
const task = (text: string, due_date: string | null = null) => ({ text, due_date, due_time: null });
const saved = () => [
  { text: "Enviar proposta", done: false, due_date: "2030-01-15" },
  { text: "Ligar para o contador", done: true, due_date: null },
];

beforeEach(() => {
  ai.generate.mockReset();
  ai.calls.length = 0;
  dbError.note = dbError.file = null;
});

describe("tarefas novas", () => {
  it("ignora caixa, acentos, pontuação e espaços, inclusive dentro da leva", () => {
    const out = newTasksOnly(
      [task("  REVISAR   orçamento! "), task("Comprar café"), task("comprar cafe."), task(" ")],
      ["Revisar orcamento"],
    );
    expect(out.map((t) => t.text)).toEqual(["Comprar café"]);
  });
});

describe("reanálise", () => {
  it("não apaga nem altera tarefas; só acrescenta a nova", async () => {
    const f = fakeDb(saved());
    aiReturns([
      task("Enviar proposta.", "2026-01-01"),
      task("ligar para o contador"),
      task("Reservar sala"),
    ]);
    expect(await runPipeline(f.db, "u", "n1", "reanalyze")).toEqual({ ok: true });
    expect(f.ops).not.toContain("delete:tasks");
    expect(f.ops).not.toContain("update:tasks");
    expect(f.tasks.map((t) => t["text"])).toEqual([
      "Enviar proposta",
      "Ligar para o contador",
      "Reservar sala",
    ]);
    expect(f.tasks[0]?.["due_date"]).toBe("2030-01-15");
    const prompt = ai.generate.mock.calls[0]![0].messages[1].content as string;
    expect(prompt).toContain("- Ligar para o contador (concluída)");
    expect(prompt).toContain("NÃO estão nessa lista");
  });

  it("falha ao gravar a tarefa nova deixa a nota com erro", async () => {
    const f = fakeDb(saved(), { insert: true });
    aiReturns([task("Reservar sala")]);
    expect((await runPipeline(f.db, "u", "n1", "reanalyze")).ok).toBe(false);
    expect(f.noteUpdates.at(-1)?.["status"]).toBe("erro");
    expect(f.noteUpdates.map((u) => u["status"])).not.toContain("pronta");
  });

  it("sem conseguir ler as tarefas, não chama a IA nem grava nada", async () => {
    const f = fakeDb(saved(), { read: true });
    expect((await runPipeline(f.db, "u", "n1", "reanalyze")).ok).toBe(false);
    expect(ai.generate).not.toHaveBeenCalled();
    expect(f.tasks).toHaveLength(2);
  });
});

describe("apagar nota", () => {
  const note = { id: "n1", attachment_path: "u/a.pdf" };

  it("apaga a nota antes do anexo", async () => {
    await deleteNote(note);
    expect(ai.calls).toEqual(["nota", "anexo"]);
  });

  it("se a nota não sai, o anexo fica", async () => {
    dbError.note = new Error("x");
    await expect(deleteNote(note)).rejects.toThrow("x");
    expect(ai.calls).toEqual(["nota"]);
  });

  it("falha no anexo só vai para o log", async () => {
    dbError.file = new Error("y");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(deleteNote(note)).resolves.toBeUndefined();
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("dia em Brasília", () => {
  it("01:30Z ainda é o dia anterior", () => {
    expect(localDate("2026-03-10T01:30:00Z")).toBe("2026-03-09");
    // Criada dia 09 (Brasília), alvo dia 11, hoje dia 10: metade do prazo já passou.
    expect(goalPace(0.3, "2026-03-10T01:30:00Z", "2026-03-11", "2026-03-10")).toBe("atrasada");
    expect(goalPace(0.3, "2026-03-10", "2026-03-11", "2026-03-10")).toBe("adiantada");
  });
});
