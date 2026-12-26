// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - TanStack devtools (dev-only, first), tanstackStart, viteReact, tailwindcss, tsConfigPaths,
//     nitro (build-only using cloudflare as a default target), VITE_* env injection, @ path alias,
//     React/TanStack dedupe, error logger plugins, and sandbox detection (port/host/strictPort).
// Never set ssr.external or resolve.external: the Worker has no runtime module resolution, so
// the build fails. Never add compression (compressPublicAssets, vite-plugin-compression):
// hosting already compresses at the edge.
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import type { Plugin } from "vite";

/**
 * Gera offline-assets.json: os arquivos que o service worker (public/sw.js) guarda para o app abrir sem
 * internet. Ficam de fora o grafo 3D (pesado, baixado só quando pedido) e as fontes de outros alfabetos.
 */
function offlineAssets(): Plugin {
  return {
    name: "offline-assets",
    apply: "build",
    applyToEnvironment: (env) => env.name === "client",
    generateBundle(_options, bundle) {
      const chunks = Object.values(bundle).flatMap((f) => (f.type === "chunk" ? [f] : []));
      const byName = new Map(chunks.map((c) => [c.fileName, c]));
      const is3D = (name: string) => !!byName.get(name)?.facadeModuleId?.includes("GraphCanvas3D");
      const reach = (start: string[], enter3D: boolean) => {
        const seen = new Set<string>();
        const todo = [...start];
        for (let name = todo.pop(); name !== undefined; name = todo.pop()) {
          const chunk = byName.get(name);
          if (!chunk || seen.has(name)) continue;
          seen.add(name);
          todo.push(...chunk.imports);
          todo.push(...chunk.dynamicImports.filter((d) => enter3D || !is3D(d)));
        }
        return seen;
      };
      const app = reach(
        chunks.filter((c) => c.isEntry).map((c) => c.fileName),
        false,
      );
      const only3D = reach(chunks.map((c) => c.fileName).filter(is3D), true);
      const files = Object.keys(bundle)
        .filter((f) => f.startsWith("assets/") && !f.endsWith(".map"))
        .filter((f) => app.has(f) || !only3D.has(f))
        .filter((f) => !f.endsWith(".woff2") || f.includes("latin"))
        .map((f) => `/${f}`)
        .sort();
      this.emitFile({
        type: "asset",
        fileName: "offline-assets.json",
        source: JSON.stringify(files),
      });
    },
  };
}

export default defineConfig({
  vite: { plugins: [offlineAssets()] },
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
});
