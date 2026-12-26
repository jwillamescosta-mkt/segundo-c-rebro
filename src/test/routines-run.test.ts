import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ai = vi.hoisted(() => ({ chatText: vi.fn(), runPipeline: vi.fn(), runSmartPass: vi.fn() }));
vi.mock("@/lib/pipeline.server", () => ({
  chatText: ai.chatText,
  runPipeline: ai.runPipeline,
  todayContext: () => ({ iso: "2026-12-26", human: "sábado, 26 de dezembro de 2026" }),
}));
vi.mock("@/lib/smart.server", () => ({ runSmartPass: ai.runSmartPass }));
vi.mock("@/lib/goals.server", () => ({ goalsContext: async () => "" }));
vi.mock("@/lib/core-context.server", () => ({ coreContext: async () => "" }));
vi.mock("@/lib/wikilink-sync", () => ({ syncWikilinks: async () => {} }));

import { runRoutine } from "@/lib/routines.server";
import { BRIEFING_HEADING, END_OF_DAY_HEADING, shortList } from "@/lib/briefing-utils";
import { limitTime } from "@/lib/routine-utils";

type Row = Record<string, unknown>;

/** Banco de mentira: um diário, tarefas, capturas de hoje e notas na fila. */
function fakeDb(o: {
  tasks?: Row[];
  today?: Row[];
  queue?: Row[];
  daily?: string;
  tasksError?: Error;
}) {
  const state = { daily: o.daily ?? null };
  const from = (table: string) => {
    const eq: Row = {};
    let write: Row | null = null;
    const answer = () => {
      if (table === "tasks")
        return o.tasksError
          ? { data: null, error: o.tasksError }
          : { data: eq["done"] === false ? (o.tasks ?? []) : [], error: null };
      if (table !== "notes") return { data: [], error: null, count: 0 };
      if (write) {
        state.daily = write["content"] as string;
        return { data: { id: "d", content: state.daily }, error: null };
      }
      if (eq["daily_date"])
        return {
          data: state.daily === null ? null : { id: "d", content: state.daily },
          error: null,
        };
      return {
        data: eq["status"] === "processando" ? (o.queue ?? []) : (o.today ?? []),
        error: null,
      };
    };
    const q: Record<string, unknown> = {
      eq: (k: string, v: unknown) => ((eq[k] = v), q),
      insert: (r: Row) => ((write = r), q),
      update: (r: Row) => ((write = r), q),
      then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
        Promise.resolve(answer()).then(ok, no),
    };
    for (const m of [
      "select",
      "lte",
      "gte",
      "lt",
      "neq",
      "order",
      "limit",
      "maybeSingle",
      "single",
    ])
      q[m] = () => q;
    return q;
  };
  return { db: { from } as never, state };
}

const task = { text: "Enviar proposta", due_date: "2026-12-26", due_time: null };
const queued = (id: string) => ({
  id,
  status: "processando",
  progress: "Na fila…",
  updated_at: "2026-12-26T12:00:00Z",
});
const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
  ai.chatText.mockReset().mockResolvedValue("### Foco do dia\nTexto da IA");
  ai.runPipeline.mockReset().mockResolvedValue({ ok: true });
  ai.runSmartPass.mockReset().mockResolvedValue({ ok: true, processed: 1 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("rotina da manhã", () => {
  it("grava o essencial antes de chamar a IA e troca pelo texto dela depois", async () => {
    const { db, state } = fakeDb({ tasks: [task] });
    let before = "";
    ai.chatText.mockImplementation(async () => {
      before = state.daily ?? "";
      return "### Foco do dia\nTexto da IA";
    });
    expect((await runRoutine(db, "u", "manha")).ok).toBe(true);
    expect(before).toContain("Enviar proposta");
    expect(state.daily).toContain("Texto da IA");
    expect(state.daily?.split(BRIEFING_HEADING)).toHaveLength(2);
  });

  it("IA que não responde: para no limite e o essencial continua no diário", async () => {
    const { db, state } = fakeDb({ tasks: [task] });
    ai.chatText.mockImplementation(never);
    const run = runRoutine(db, "u", "manha");
    await vi.advanceTimersByTimeAsync(61_000);
    expect((await run).ok).toBe(false);
    expect(state.daily).toContain("Enviar proposta");
  });

  it("falha da IA não estraga um briefing bom que já estava lá, nem o texto da pessoa", async () => {
    const daily = `# Diário\n\nMinha anotação\n\n${BRIEFING_HEADING}\n\nBriefing bom\n`;
    const { db, state } = fakeDb({ tasks: [task], daily });
    ai.chatText.mockRejectedValue(new Error("fora do ar"));
    expect((await runRoutine(db, "u", "manha")).ok).toBe(false);
    expect(state.daily).toBe(daily);
  });

  it("falha ao ler as tarefas não vira 'nenhuma tarefa' no diário", async () => {
    const { db, state } = fakeDb({ tasksError: new Error("banco") });
    expect((await runRoutine(db, "u", "manha")).ok).toBe(false);
    expect(state.daily).toBeNull();
  });
});

describe("rotina do fim do dia", () => {
  const today = [{ title: "Ideia", type: "ideia", summary: "x" }];

  it("captura travada não impede o resumo nem as conexões", async () => {
    const { db, state } = fakeDb({ tasks: [task], today, queue: [queued("a"), queued("b")] });
    ai.runPipeline.mockImplementation(never);
    const run = runRoutine(db, "u", "fim-do-dia");
    await vi.advanceTimersByTimeAsync(41_000);
    expect((await run).ok).toBe(true);
    expect(state.daily).toContain("Texto da IA");
    expect(ai.runSmartPass).toHaveBeenCalledOnce();
  });

  it("resumo que falha é informado, e as pendências e conexões ficam", async () => {
    const { db, state } = fakeDb({ tasks: [task], today });
    ai.chatText.mockRejectedValue(new Error("fora do ar"));
    expect((await runRoutine(db, "u", "fim-do-dia")).ok).toBe(false);
    expect(state.daily).toContain(END_OF_DAY_HEADING);
    expect(state.daily).toContain("Enviar proposta");
    expect(ai.runSmartPass).toHaveBeenCalledOnce();
  });

  it("retoma só o que está parado", async () => {
    const working = {
      ...queued("agora"),
      progress: "Analisando…",
      updated_at: new Date().toISOString(),
    };
    const { db } = fakeDb({ queue: [queued("a"), working] });
    await runRoutine(db, "u", "fim-do-dia");
    expect(ai.runPipeline.mock.calls.map((c) => c[2])).toEqual(["a"]);
  });

  it("dia sem captura não gasta IA", async () => {
    const { db, state } = fakeDb({ tasks: [task] });
    await runRoutine(db, "u", "fim-do-dia");
    expect(ai.chatText).not.toHaveBeenCalled();
    expect(state.daily).toContain("Nenhuma captura hoje.");
  });
});

describe("apoio", () => {
  it("lista curta conta o que ficou de fora", () => {
    expect(shortList(["- a", "- b", "- c"], "nada", 2)).toBe("- a\n- b\n- e mais 1");
    expect(shortList([], "nada")).toBe("nada");
  });
  it("limitTime devolve o resultado que chega a tempo", async () => {
    await expect(limitTime(Promise.resolve(1), 10)).resolves.toBe(1);
  });
});
