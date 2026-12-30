// dev-hub's own lint rules. They turn the architecture (D8) and design-system
// (D14) decisions into errors that `vp check` and the Stop gate report.

import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { definePlugin, defineRule } from "vite-plus/lint/plugins";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where a file sits: { area: "features", feature: "x" } | { area: "core" } | { area: "other" }. */
function placeOf(absPath) {
  const parts = relative(ROOT, absPath).split(sep);
  if (parts[0] === "features" && parts[1])
    return { area: "features", feature: parts[1], rest: parts.slice(2) };
  if (parts[0] === "core") return { area: "core", rest: parts.slice(1) };
  return { area: "other", rest: parts };
}

/** Calls `check(specifier, node)` for every import, export-from, and dynamic import. */
function eachImport(check) {
  const visit = (node) => {
    if (node.source && typeof node.source.value === "string") check(node.source.value, node.source);
  };
  return {
    ImportDeclaration: visit,
    ExportNamedDeclaration: visit,
    ExportAllDeclaration: visit,
    ImportExpression(node) {
      if (node.source.type === "Literal" && typeof node.source.value === "string")
        check(node.source.value, node.source);
    },
  };
}

const featureImports = defineRule({
  meta: {
    messages: {
      otherFeature:
        'A feature imports only "@dev-hub/core" and its own files; "{{spec}}" reaches outside (D8). Use a verb or a core event for other features.',
      workspace:
        'A feature may import only "@dev-hub/core" from the workspace, not "{{spec}}" (D8).',
    },
  },
  create(context) {
    const here = placeOf(context.filename);
    if (here.area !== "features") return {};
    return eachImport((spec, node) => {
      if (
        spec.startsWith("@dev-hub/") &&
        spec !== "@dev-hub/core" &&
        !spec.startsWith("@dev-hub/core/")
      ) {
        context.report({ node, messageId: "workspace", data: { spec } });
      } else if (spec.startsWith(".")) {
        const target = placeOf(resolve(dirname(context.filename), spec));
        if (target.area !== "features" || target.feature !== here.feature) {
          context.report({ node, messageId: "otherFeature", data: { spec } });
        }
      }
    });
  },
});

const coreImports = defineRule({
  meta: {
    messages: {
      feature:
        'Core never imports a feature; "{{spec}}" does (D8). Features register themselves with core.',
    },
  },
  create(context) {
    if (placeOf(context.filename).area !== "core") return {};
    return eachImport((spec, node) => {
      const reachesFeature =
        spec.startsWith("@dev-hub/feature-") ||
        (spec.startsWith(".") &&
          placeOf(resolve(dirname(context.filename), spec)).area === "features");
      if (reachesFeature) context.report({ node, messageId: "feature", data: { spec } });
    });
  },
});

// D14: feature UI is built from core's UI package (shadcn plus the capped
// custom pieces), never from raw elements or other component libraries.
const UI_LIBRARIES =
  /^(@radix-ui\/|@base-ui-components\/|@base-ui\/|radix-ui$|@headlessui\/|@mui\/|@chakra-ui\/|antd$|@mantine\/|@ui-sdk\/|react-aria|recharts$)/;
const RAW_ELEMENTS = new Set([
  "button",
  "input",
  "select",
  "textarea",
  "dialog",
  "table",
  "details",
]);

const uiFromCore = defineRule({
  meta: {
    messages: {
      library:
        'Feature UI uses components from "@dev-hub/core/ui", not "{{spec}}" (D14). If shadcn or the custom inventory lacks it, propose a new piece.',
      raw: 'Use the shadcn component from "@dev-hub/core/ui" instead of a raw <{{tag}}> (D14).',
    },
  },
  create(context) {
    if (placeOf(context.filename).area !== "features") return {};
    return {
      ...eachImport((spec, node) => {
        if (UI_LIBRARIES.test(spec)) context.report({ node, messageId: "library", data: { spec } });
      }),
      JSXOpeningElement(node) {
        if (node.name.type === "JSXIdentifier" && RAW_ELEMENTS.has(node.name.name)) {
          context.report({ node, messageId: "raw", data: { tag: node.name.name } });
        }
      },
    };
  },
});

const PALETTE =
  "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|black|white";
const RAW_COLOR = new RegExp(
  `(^|\\s|:)(bg|text|border|ring|outline|fill|stroke|from|via|to|divide|placeholder|caret|accent|decoration|shadow)-(${PALETTE})(-\\d{2,3})?(\\/\\d+)?(?=\\s|$)`,
);
const ARBITRARY = /(^|\s|:)[a-z-]+-\[[^\]]+\]/;
const DARK = /(^|\s)dark:/;

const tokenClasses = defineRule({
  meta: {
    messages: {
      color:
        'Use a semantic token (e.g. text-muted-foreground, bg-primary, a status tone) instead of the raw colour in "{{cls}}" (D14).',
      arbitrary: 'Use the design scale instead of the arbitrary value in "{{cls}}" (D14).',
      dark: 'Dark mode comes from the theme variables; remove the dark: class in "{{cls}}" (D14).',
    },
  },
  create(context) {
    const area = placeOf(context.filename).area;
    if (area !== "features" && area !== "other") return {};
    if (area === "other" && !relative(ROOT, context.filename).startsWith(`web${sep}`)) return {};
    const check = (value, node) => {
      if (typeof value !== "string") return;
      if (DARK.test(value)) context.report({ node, messageId: "dark", data: { cls: value } });
      else if (RAW_COLOR.test(value))
        context.report({ node, messageId: "color", data: { cls: value } });
      else if (ARBITRARY.test(value))
        context.report({ node, messageId: "arbitrary", data: { cls: value } });
    };
    const inClassContext = (node) => {
      for (let p = node.parent; p; p = p.parent) {
        if (p.type === "JSXAttribute")
          return p.name.name === "className" || p.name.name === "class";
        if (p.type === "CallExpression") {
          const callee = p.callee.type === "Identifier" ? p.callee.name : "";
          if (["cn", "clsx", "cva", "twMerge"].includes(callee)) return true;
        }
      }
      return false;
    };
    return {
      Literal(node) {
        if (inClassContext(node)) check(node.value, node);
      },
      TemplateElement(node) {
        if (inClassContext(node)) check(node.value.cooked, node);
      },
    };
  },
});

// T-31: what reacts to a click is a control, so it gets the pointer core/ui's
// base styles give controls, a tab stop and a name for screen readers. A plain
// element with a click handler is neither: make it a <button> (Button in a
// feature) or give it a role (and a tabIndex and key handling to match). A
// box that only hears clicks bubbling up from its buttons says so with
// role="presentation".
const CLICKABLE_TAGS = new Set([
  "button",
  "a",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "option",
]);
const CLICK_HANDLERS = new Set(["onClick", "onDoubleClick"]);

const clickNeedsRole = defineRule({
  meta: {
    messages: {
      role: 'A <{{tag}}> with {{handler}} is not a control: make it a button, or give it a role, a tabIndex and key handling; a box that only hears its buttons\' clicks bubble takes role="presentation" (T-31).',
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== "JSXIdentifier") return;
        const tag = node.name.name;
        const named = (n) =>
          node.attributes.find((a) => a.type === "JSXAttribute" && a.name.name === n);
        if (!/^[a-z]/.test(tag) || (CLICKABLE_TAGS.has(tag) && (tag !== "a" || named("href"))))
          return;
        if (named("role")) return;
        const handler = node.attributes.find(
          (a) => a.type === "JSXAttribute" && CLICK_HANDLERS.has(a.name.name),
        );
        if (handler)
          context.report({ node, messageId: "role", data: { tag, handler: handler.name.name } });
      },
    };
  },
});

export default definePlugin({
  meta: { name: "dev-hub" },
  rules: {
    "feature-imports": featureImports,
    "core-imports": coreImports,
    "ui-from-core": uiFromCore,
    "token-classes": tokenClasses,
    "click-needs-role": clickNeedsRole,
  },
});
