/** Proteções que o navegador aplica às páginas do app. */

/** Só o editor do Lovable pode mostrar o app dentro de outra página (é a prévia do projeto). */
const FRAME_ANCESTORS = "frame-ancestors 'self' https://lovable.dev https://*.lovable.dev";

export function contentSecurityPolicy(supabaseUrl: string | undefined) {
  const db = supabaseUrl && URL.canParse(supabaseUrl) ? new URL(supabaseUrl).origin : "";
  const socket = db.replace(/^http/, "ws");
  return [
    "default-src 'self'",
    // 'unsafe-inline': o TanStack Start e o tema claro/escuro usam pequenos scripts dentro da página.
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' data: https://fonts.gstatic.com",
    // Imagens de links capturados vêm de qualquer site.
    "img-src 'self' data: blob: https:",
    `media-src 'self' blob: ${db}`.trim(),
    `connect-src 'self' data: blob: ${db} ${socket}`.trim(),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    FRAME_ANCESTORS,
  ].join("; ");
}

/** Acrescenta as proteções às páginas HTML. As demais respostas (API, agenda, arquivos) passam como estão. */
export function withSecurityHeaders(response: Response, supabaseUrl: string | undefined) {
  if (!(response.headers.get("content-type") ?? "").includes("text/html")) return response;
  const headers = new Headers(response.headers);
  headers.set("content-security-policy", contentSecurityPolicy(supabaseUrl));
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("permissions-policy", "microphone=(self), camera=(self), geolocation=(), payment=()");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
