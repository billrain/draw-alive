import { defineConfig, loadEnv, type Plugin } from "vite";

/**
 * Dev-only: serve the `api/beautify` serverless function so `npm run dev`
 * works locally (in production Vercel/Netlify runs the same file). Loads
 * the non-VITE_ env vars (e.g. DASHSCOPE_API_KEY) into process.env so the
 * handler can read its secret.
 */
function devApiPlugin(env: Record<string, string>): Plugin {
  return {
    name: "draw-alive-dev-api",
    apply: "serve",
    configResolved() {
      for (const [k, v] of Object.entries(env)) {
        if (process.env[k] === undefined) process.env[k] = v;
      }
    },
    configureServer(server) {
      const mountApi = (route: string, modulePath: string) => {
        server.middlewares.use(route, async (req, res, next) => {
          try {
            const mod = await server.ssrLoadModule(modulePath);
            await mod.default(req, res);
          } catch (err) {
            next(err);
          }
        });
      };
      mountApi("/api/beautify", "/api/beautify.ts");
      mountApi("/api/detect-facing", "/api/detect-facing.ts");
    },
  };
}

// Static SPA. `base: "./"` keeps asset paths relative so the built
// site works on GitHub Pages and any subpath host without extra config.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    base: "./",
    build: { target: "es2022" },
    plugins: [devApiPlugin(env)],
  };
});
