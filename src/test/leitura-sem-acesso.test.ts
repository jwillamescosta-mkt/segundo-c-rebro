import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

const from = vi.fn();
const getSession = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => from(t), auth: { getSession: () => getSession() } },
}));

import { noteQuery, notesQuery } from "@/lib/brain";

it("sem acesso válido não lê do banco e não troca a cópia do aparelho por vazio", async () => {
  getSession.mockResolvedValue({ data: { session: null }, error: new Error("sem rede") });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  qc.setQueryData(["notes"], [{ id: "n1" }] as never, { updatedAt: 1 });
  qc.setQueryData(["note", "n1"], { id: "n1" } as never, { updatedAt: 1 });
  await expect(qc.fetchQuery(notesQuery)).rejects.toThrow("sem rede");
  await expect(qc.fetchQuery(noteQuery("n1"))).rejects.toThrow("sem rede");
  expect(from).not.toHaveBeenCalled();
  expect(qc.getQueryData(["notes"])).toEqual([{ id: "n1" }]);
  expect(qc.getQueryData(["note", "n1"])).toEqual({ id: "n1" });
});
