import { onlineManager, QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildRecord,
  createDeviceData,
  DATA_VERSION,
  MAX_AGE_MS,
  MAX_NOTES,
  storedUserId,
  type DeviceRecord,
  type DeviceStore,
} from "@/lib/offline-data";
import { readBackup, writeBackup } from "@/lib/draft-backup";

const note = (id: string, updated_at = "2026-01-01") => ({ id, updated_at, content: id });

function fakeStore(initial: unknown = null) {
  const db = { value: initial, writes: 0, erased: 0 };
  const store: DeviceStore = {
    read: async () => db.value,
    write: async (r) => {
      db.writes++;
      db.value = structuredClone(r);
    },
    erase: async () => {
      db.erased++;
      db.value = null;
    },
  };
  return { db, store };
}

function recordOf(owner: string, patch: Partial<DeviceRecord> = {}) {
  const qc = new QueryClient();
  qc.setQueryData(["notes"], [note("a")], { updatedAt: 1000 });
  return { ...buildRecord(qc, owner), ...patch };
}

const keys = (r: DeviceRecord) => r.data.queries.map((q) => q.queryKey.join("/")).sort();

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  vi.useRealTimers();
  onlineManager.setOnline(true);
  localStorage.clear();
});

describe("o que vai para o aparelho", () => {
  it("só as listas, os cards e as notas abertas", () => {
    const qc = new QueryClient();
    for (const key of [["notes"], ["links"], ["tasks"], ["events"]]) qc.setQueryData(key, []);
    qc.setQueryData(["cards", "meta"], []);
    qc.setQueryData(["cards", "due", "2026-01-01"], []);
    qc.setQueryData(["goals"], { goals: [] });
    qc.setQueryData(["capture_tokens"], [{ token: "x" }]);
    qc.setQueryData(["shared", "t"], {});
    qc.setQueryData(["notes"], [note("n1")]);
    qc.setQueryData(["note", "n1"], note("n1"));
    qc.setQueryData(["note", "sumiu"], null);
    expect(keys(buildRecord(qc, "u"))).toEqual(
      ["cards/meta", "events", "links", "note/n1", "notes", "tasks"].sort(),
    );
  });

  it("guarda o que já foi lido mesmo se a última tentativa falhou; o que nunca veio não", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(["links"], [1], { updatedAt: 5 });
    const fail = () => Promise.reject(new Error("sem rede"));
    await qc.fetchQuery({ queryKey: ["links"], queryFn: fail }).catch(() => {});
    await qc.fetchQuery({ queryKey: ["tasks"], queryFn: fail }).catch(() => {});
    const r = buildRecord(qc, "u");
    expect(keys(r)).toEqual(["links"]);
    expect(r.data.queries[0]!.state).toMatchObject({ status: "success", error: null });
    expect(r.data.queries[0]!.state.dataUpdatedAt).toBe(5);
  });

  it("fica com as 100 notas mexidas por último e tira as excluídas", () => {
    const qc = new QueryClient();
    const day = (i: number) => new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString();
    for (let i = 0; i < MAX_NOTES + 5; i++)
      qc.setQueryData(["note", `n${i}`], note(`n${i}`, day(i)), { updatedAt: 10 });
    expect(keys(buildRecord(qc, "u"))).toHaveLength(MAX_NOTES);
    expect(keys(buildRecord(qc, "u"))).not.toContain("note/n4");
    qc.setQueryData(["notes"], [note("n104")], { updatedAt: 20 });
    expect(keys(buildRecord(qc, "u"))).toEqual(["note/n104", "notes"]);
  });
});

describe("abrir o app", () => {
  it("traz a cópia com o horário original e sem trocar dado mais novo", async () => {
    const qcOld = new QueryClient();
    qcOld.setQueryData(["notes"], [note("velha"), note("a")], { updatedAt: 1000 });
    qcOld.setQueryData(["note", "a"], note("a"), { updatedAt: 1000 });
    const { store } = fakeStore(buildRecord(qcOld, "u"));
    const d = createDeviceData(store, () => "u");
    const qc = new QueryClient();
    qc.setQueryData(["notes"], [note("nova")]);
    await d.restore(qc);
    expect(qc.getQueryData(["notes"])).toEqual([note("nova")]);
    expect(qc.getQueryState(["note", "a"])!.dataUpdatedAt).toBe(1000);
    expect(d.isDeviceCopy(["note", "a"], 1000)).toBe(true);
    expect(d.isDeviceCopy(["notes"], qc.getQueryState(["notes"])!.dataUpdatedAt)).toBe(false);
  });

  it.each([
    ["de outra conta", recordOf("outra")],
    ["com mais de 30 dias", recordOf("u", { savedAt: Date.now() - MAX_AGE_MS - 1000 })],
    ["de outro formato", recordOf("u", { version: DATA_VERSION + 1 })],
  ])("apaga e não mostra a cópia %s", async (_, record) => {
    const { db, store } = fakeStore(record);
    const qc = new QueryClient();
    await createDeviceData(store, () => "u").restore(qc);
    expect(db.erased).toBe(1);
    expect(qc.getQueryData(["notes"])).toBeUndefined();
  });

  it("não espera mais que 1,5 s", async () => {
    const d = createDeviceData(
      { ...fakeStore().store, read: () => new Promise(() => {}) },
      () => "u",
    );
    const done = vi.fn();
    void d.restore(new QueryClient()).then(done);
    await vi.advanceTimersByTimeAsync(1600);
    expect(done).toHaveBeenCalled();
  });
});

describe("gravar e sair", () => {
  it("grava depois de uma mudança, com espera", async () => {
    const { db, store } = fakeStore();
    const d = createDeviceData(store, () => "u");
    const qc = new QueryClient();
    await d.restore(qc);
    qc.setQueryData(["notes"], [note("a")]);
    qc.setQueryData(["notes"], [note("b")]);
    expect(db.writes).toBe(0);
    await vi.advanceTimersByTimeAsync(2100);
    expect(db.writes).toBe(1);
    expect((db.value as DeviceRecord).owner).toBe("u");
  });

  it("não grava dados de uma conta em nome de outra, nem os mostra", async () => {
    const { db, store } = fakeStore();
    let owner = "u";
    const d = createDeviceData(store, () => owner);
    const qc = new QueryClient();
    await d.restore(qc);
    qc.setQueryData(["notes"], [note("a")]);
    owner = "v";
    await d.save();
    expect(db.writes).toBe(0);
    await d.restore(qc);
    expect(qc.getQueryData(["notes"])).toBeUndefined();
  });

  it("forget apaga a cópia e os rascunhos e não grava mais nada", async () => {
    const { db, store } = fakeStore(recordOf("u"));
    const d = createDeviceData(store, () => "u");
    const qc = new QueryClient();
    await d.restore(qc);
    writeBackup("a", { title: "t", content: "c", base: { title: "t", content: "" } });
    await d.forget();
    expect(db.value).toBeNull();
    expect(readBackup("a")).toBeNull();
    qc.setQueryData(["notes"], [note("b")]);
    await vi.advanceTimersByTimeAsync(2100);
    await d.save();
    await d.restore(new QueryClient());
    expect(db.value).toBeNull();
    expect(db.writes).toBe(0);
  });

  it("o dono é o id da sessão guardada pelo Supabase", () => {
    expect(storedUserId()).toBeNull();
    localStorage.setItem("sb-abc-auth-token-code-verifier", '"x"');
    localStorage.setItem("sb-abc-auth-token", JSON.stringify({ user: { id: "u1" } }));
    expect(storedUserId()).toBe("u1");
  });
});
