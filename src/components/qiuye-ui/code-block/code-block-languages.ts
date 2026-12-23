import { Prism } from "prism-react-renderer";
import bash from "refractor/bash";
import csharp from "refractor/csharp";
import dart from "refractor/dart";
import diff from "refractor/diff";
import docker from "refractor/docker";
import ini from "refractor/ini";
import java from "refractor/java";
import less from "refractor/less";
import lua from "refractor/lua";
import php from "refractor/php";
import r from "refractor/r";
import ruby from "refractor/ruby";
import scss from "refractor/scss";
import toml from "refractor/toml";

/**
 * 补充 prism-react-renderer 未内置的语法。
 *
 * prism-react-renderer 自带一份独立的 Prism，只内置二十多种语言。refractor 的语法文件
 * 导出为“接收 Prism 实例的函数”，可以直接注册到这份实例上，不需要污染全局 `window.Prism`。
 *
 * 需要更多语言时，从 `refractor/<语言名>` 导入并加入 `EXTRA_SYNTAXES`；
 * 想减小体积时，删掉用不到的导入即可。
 */

type PrismLanguages = Record<string, unknown>;

interface SyntaxHost {
  languages: PrismLanguages;
  register: (syntax: SyntaxDefinition) => void;
}

interface SyntaxDefinition {
  (prism: never): void;
  displayName: string;
}

const EXTRA_SYNTAXES: SyntaxDefinition[] = [
  bash,
  csharp,
  dart,
  diff,
  docker,
  ini,
  java,
  less,
  lua,
  php,
  r,
  ruby,
  scss,
  toml,
];

/** 别名 → 已注册的语言。Vue / Svelte 没有独立语法，按 HTML 高亮模板与内嵌脚本 */
const LANGUAGE_ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  cs: "csharp",
  dockerfile: "docker",
  rb: "ruby",
  vue: "markup",
  svelte: "markup",
};

function createSyntaxHost(): SyntaxHost {
  // 以 Prism 为原型：languages、hooks 等直接共用，只补上 refractor 依赖的 register
  const host = Object.create(Prism) as SyntaxHost;
  host.register = (syntax) => {
    // 已有的语法（内置的 css、clike、markup 等）不重复注册，避免覆盖其扩展
    if (syntax.displayName in host.languages) return;
    (syntax as unknown as (prism: SyntaxHost) => void)(host);
  };
  return host;
}

/** 注册补充语法与别名，可重复调用 */
export function registerCodeBlockLanguages(): void {
  const host = createSyntaxHost();
  EXTRA_SYNTAXES.forEach((syntax) => host.register(syntax));

  const languages = host.languages;
  Object.entries(LANGUAGE_ALIASES).forEach(([alias, target]) => {
    if (!(alias in languages) && target in languages) {
      languages[alias] = languages[target];
    }
  });
}
