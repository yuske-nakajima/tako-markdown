import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const directory = (name: string) =>
  fileURLToPath(new URL(name, import.meta.url));

/**
 * 文書の枠の中で動くスクリプト。オリジンのない枠はモジュールを読めないので、1 つのスクリプトにする。
 * diagram は図を描くライブラリーで、大きいので図のある文書だけが読む。
 */
const script = (name: string): UserConfig => ({
  root: directory(`src/web/${name}`),
  // ライブラリーのビルドでは、process.env が置き換わらずに残る
  define: { "process.env.NODE_ENV": '"production"' },
  build: {
    outDir: directory(`dist/web/scripts/${name}`),
    emptyOutDir: true,
    license: { fileName: `${name}-licenses.md` },
    chunkSizeWarningLimit: 6000,
    lib: {
      entry: "main.ts",
      formats: ["iife"],
      name: "takoMarkdown",
      fileName: () => `${name}.js`,
      cssFileName: name,
    },
  },
});

// 会話の中の画面は、ほかのファイルを読めない。どの画面も 1 つの HTML にまとめる。
// 1 度のビルドでまとめられる画面は 1 つなので、画面の名前を --mode で受け取る
export default defineConfig(({ mode }) =>
  mode === "document" || mode === "diagram"
    ? script(mode)
    : {
        root: directory(`src/web/${mode}`),
        plugins: [viteSingleFile()],
        build: {
          outDir: directory(`dist/web/${mode}`),
          emptyOutDir: true,
        },
      },
);
