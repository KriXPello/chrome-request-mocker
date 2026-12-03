import path from "node:path";
import { defineConfig } from "@rspack/cli";
import { rspack, type Configuration } from "@rspack/core";

const root = import.meta.dirname;

const common: Configuration = {
  context: root,
  devtool: "source-map",
  output: {
    path: path.join(root, "dist"),
    filename: "[name].js",
    publicPath: "/",
    chunkLoading: false,
    asyncChunks: false
  },
  resolve: {
    extensions: [".ts", ".js"],
    extensionAlias: {
      ".js": [".ts", ".js"]
    }
  },
  module: {
    rules: [
      {
        test: /\.ts$/,
        exclude: /node_modules/,
        loader: "builtin:swc-loader",
        options: {
          jsc: {
            parser: { syntax: "typescript" },
            target: "es2022"
          }
        }
      },
      {
        test: /\.css$/,
        type: "css"
      }
    ]
  },
  optimization: {
    splitChunks: false,
    runtimeChunk: false
  }
};

const pages = [
  {
    name: "popup",
    styles: ["method-indicator", "rule-details"]
  },
  {
    name: "settings",
    styles: []
  },
  {
    name: "viewer",
    styles: ["method-indicator", "rule-details"]
  },
  {
    name: "file",
    styles: []
  }
];

export default defineConfig([
  {
    ...common,
    name: "background",
    target: ["webworker", "es2022"],
    entry: {
      "background/index": "./src/background/index.ts"
    },
    output: {
      ...common.output,
      module: true,
      library: { type: "module" }
    }
  },
  {
    ...common,
    name: "content",
    target: ["web", "es2022"],
    entry: {
      "content/bridge": "./src/content/bridge.ts",
      "content/interceptor-main": "./src/content/interceptor-main.ts"
    },
    output: {
      ...common.output,
      iife: true
    }
  },
  {
    ...common,
    name: "offscreen-document",
    target: ["web", "es2022"],
    entry: {
      "offscreen-runtime/index": "./src/offscreen-runtime/index.ts"
    },
    output: {
      ...common.output,
      module: true
    },
    plugins: [
      new rspack.CopyRspackPlugin({
        patterns: [
          { from: "src/offscreen-runtime/index.html", to: "offscreen-runtime/index.html" }
        ]
      })
    ]
  },
  {
    ...common,
    name: "offscreen-worker",
    target: ["webworker", "es2022"],
    entry: {
      "offscreen-runtime/worker": "./src/offscreen-runtime/worker.ts"
    },
    output: {
      ...common.output,
      module: true
    },
    performance: {
      assetFilter: (filename) => filename.endsWith(".js")
    },
    plugins: [
      new rspack.CopyRspackPlugin({
        patterns: [
          { from: "node_modules/quickjs-wasi/quickjs.wasm", to: "offscreen-runtime/quickjs.wasm" },
          { from: "node_modules/quickjs-wasi/LICENSE", to: "licenses/quickjs-wasi.txt" }
        ]
      })
    ]
  },
  {
    ...common,
    name: "ui",
    target: ["web", "es2022"],
    entry: Object.fromEntries(pages.map(({ name, styles }) => [
      `ui/${name}/index`,
      [
        ...styles.map((style) => `./src/ui/controls/${style}.css`),
        `./src/ui/${name}/styles.css`,
        `./src/ui/${name}/index.ts`
      ]
    ])),
    output: {
      ...common.output,
      module: true
    },
    performance: {
      assetFilter: (filename) => /\.(js|css)$/.test(filename)
    },
    plugins: [
      ...pages.map(({ name }) => new rspack.HtmlRspackPlugin({
        template: `./src/ui/${name}/index.html`,
        filename: `ui/${name}/index.html`,
        chunks: [`ui/${name}/index`],
        scriptLoading: "module"
      })),
      new rspack.CopyRspackPlugin({
        patterns: [
          { from: "public", to: ".", info: { minimized: true } },
          { from: "node_modules/codemirror/LICENSE", to: "licenses/codemirror.txt" },
          { from: "node_modules/zod/LICENSE", to: "licenses/zod.txt" }
        ]
      })
    ]
  }
]);
