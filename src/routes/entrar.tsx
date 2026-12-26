import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Brain, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/entrar")({
  ssr: false,
  head: () => ({
    meta: [
      { title: "Entrar — Segundo Cérebro" },
      { name: "description", content: "Entre no seu Segundo Cérebro privado." },
      { property: "og:title", content: "Entrar — Segundo Cérebro" },
      { property: "og:description", content: "Acesse seu segundo cérebro pessoal." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AuthPage,
});

function traduzErro(msg: string) {
  if (/invalid login/i.test(msg)) return "E-mail ou senha incorretos.";
  if (/email not confirmed/i.test(msg))
    return "Confirme seu e-mail antes de entrar (veja sua caixa de entrada).";
  return msg;
}

export function AuthPage() {
  const nav = useNavigate();
  const [mode, setMode] = useState<"entrar" | "recuperar">("entrar");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === "PASSWORD_RECOVERY") nav({ to: "/reset-password" });
      else if (s) nav({ to: "/inicio" });
    });
    supabase.auth.getSession().then(({ data: d }) => d.session && nav({ to: "/inicio" }));
    return () => data.subscription.unsubscribe();
  }, [nav]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      if (mode === "recuperar") {
        const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) throw error;
        setSent(true);
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) {
      toast.error(traduzErro(err instanceof Error ? err.message : String(err)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-2.5">
          <div className="flex size-9 items-center justify-center rounded-md border bg-panel">
            <Brain className="size-5 text-primary" strokeWidth={1.75} />
          </div>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Segundo Cérebro</h1>
            <p className="text-xs text-muted-foreground">Capture. Conecte. Reencontre.</p>
          </div>
        </div>

        {sent ? (
          <div className="rounded-lg border bg-panel p-5 text-sm">
            <p className="font-medium">Confira seu e-mail</p>
            <p className="mt-1 text-muted-foreground">
              Se existe uma conta com <span className="text-foreground">{email}</span>, você
              receberá um link para definir uma nova senha. Confira também o spam.
            </p>
            <Button
              variant="ghost"
              className="mt-3 px-0"
              onClick={() => {
                setSent(false);
                setMode("entrar");
              }}
            >
              Voltar para entrar
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4 rounded-lg border bg-panel p-5">
            <h2 className="font-medium">{mode === "recuperar" ? "Recuperar senha" : "Entrar"}</h2>
            <div className="space-y-1.5">
              <Label htmlFor="email">E-mail</Label>
              <Input
                id="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            {mode !== "recuperar" && (
              <div className="space-y-1.5">
                <Label htmlFor="password">Senha</Label>
                <Input
                  id="password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="size-4 animate-spin" />}
              {mode === "recuperar" ? "Enviar link de recuperação" : "Entrar"}
            </Button>
            <Button
              type="button"
              variant="link"
              className="w-full"
              disabled={busy}
              onClick={() => {
                setMode(mode === "recuperar" ? "entrar" : "recuperar");
                setPassword("");
              }}
            >
              {mode === "recuperar" ? "Voltar para entrar" : "Esqueci minha senha"}
            </Button>
          </form>
        )}
        <p className="mt-4 text-center text-xs text-muted-foreground">
          Tudo é privado e só você vê suas notas.
        </p>
      </div>
    </div>
  );
}
