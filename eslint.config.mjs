import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

export default defineConfig([
  globalIgnores([
    "node_modules/**",
    "dist/**",
    "main.js",
    "sediment-安装分发/**",
    "esbuild.config.mjs",
    "src/changelog.ts",
    "src/agent/bridge-source.ts",
    "examples/**",
    ".obsidian/**",
    // 测试运行前生成的临时打包产物
    "tests/.*.bundle.cjs",
  ]),
  ...obsidianmd.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          // 脚本、测试、mcp-server 不在 tsconfig 主工程内，走 default project；
          // 默认上限 8 个文件，这里放宽到覆盖全部这类文件。
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 40,
          allowDefaultProject: [
            "eslint.config.mjs",
            "scripts/*.mjs",
            "tests/*.ts",
            "tests/*.cjs",
            "tests/suites/*.ts",
            "tests/helpers.ts",
            "mcp-server/*.mjs",
          ],
        },
      },
    },
    rules: {
      // 项目既有约定：测试中允许显式 any，保留非空断言与 console
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-non-null-assertion": "off",
      "no-console": "off",
      // AgentApi 的审核队列已改为显式委托，无类/接口合并，保留默认即可
    },
  },
  {
    // 测试与脚本沿用 node:test 的同步登记风格，且历史导入清单冗余；
    // 这些规则在测试代码里只会产生噪声，保留其余规则（如未定义变量、正则写法）。
    files: ["tests/**/*.ts", "scripts/**/*.mjs", "mcp-server/**/*.mjs"],
    rules: {
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/unbound-method": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/no-unused-vars": "off",
      "no-regex-spaces": "off",
    },
  },
]);
