// Proves each dev-hub lint rule fires on the code it exists to stop.

import { join } from "node:path";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";
import plugin from "./dev-hub.js";

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester();
const root = join(import.meta.dirname, "..");
const at = (path: string) => join(root, path);
const rule = (name: string) => plugin.rules[name];

tester.run("feature-imports", rule("feature-imports"), {
  valid: [
    { filename: at("features/a/x.ts"), code: `import { defineVerb } from "@dev-hub/core";` },
    { filename: at("features/a/ui/x.ts"), code: `import { y } from "../verbs/y.ts";` },
  ],
  invalid: [
    {
      filename: at("features/a/x.ts"),
      code: `import { y } from "../b/y.ts";`,
      errors: [{ messageId: "otherFeature" }],
    },
    {
      filename: at("features/a/x.ts"),
      code: `import b from "@dev-hub/feature-b";`,
      errors: [{ messageId: "workspace" }],
    },
  ],
});

tester.run("core-imports", rule("core-imports"), {
  valid: [{ filename: at("core/x.ts"), code: `import { z } from "zod";` }],
  invalid: [
    {
      filename: at("core/x.ts"),
      code: `import a from "../features/a/manifest.ts";`,
      errors: [{ messageId: "feature" }],
    },
    {
      filename: at("core/x.ts"),
      code: `const a = import("@dev-hub/feature-a");`,
      errors: [{ messageId: "feature" }],
    },
  ],
});

tester.run("ui-from-core", rule("ui-from-core"), {
  valid: [
    {
      filename: at("features/a/ui/x.tsx"),
      code: `import { Button } from "@dev-hub/core/ui"; const x = <Button />;`,
    },
  ],
  invalid: [
    {
      filename: at("features/a/ui/x.tsx"),
      code: `const x = <button>Go</button>;`,
      errors: [{ messageId: "raw" }],
    },
    {
      filename: at("features/a/ui/x.tsx"),
      code: `import * as D from "@radix-ui/react-dialog";`,
      errors: [{ messageId: "library" }],
    },
  ],
});

tester.run("token-classes", rule("token-classes"), {
  valid: [
    {
      filename: at("features/a/ui/x.tsx"),
      code: `const x = <div className="bg-primary text-muted-foreground p-4" />;`,
    },
    { filename: at("web/src/x.tsx"), code: `const x = cn("text-status-danger", "gap-2");` },
  ],
  invalid: [
    {
      filename: at("features/a/ui/x.tsx"),
      code: `const x = <div className="text-red-500" />;`,
      errors: [{ messageId: "color" }],
    },
    {
      filename: at("features/a/ui/x.tsx"),
      code: `const x = <div className="w-[317px]" />;`,
      errors: [{ messageId: "arbitrary" }],
    },
    {
      filename: at("web/src/x.tsx"),
      code: `const x = cn("bg-card dark:bg-black");`,
      errors: [{ messageId: "dark" }],
    },
  ],
});

tester.run("click-needs-role", rule("click-needs-role"), {
  valid: [
    { filename: at("web/src/x.tsx"), code: `const x = <button onClick={go}>Go</button>;` },
    { filename: at("web/src/x.tsx"), code: `const x = <a href="/x" onClick={go}>Go</a>;` },
    {
      filename: at("web/src/x.tsx"),
      code: `const x = <div role="button" tabIndex={0} onClick={go} />;`,
    },
    { filename: at("features/a/ui/x.tsx"), code: `const x = <Button onClick={go} />;` },
    { filename: at("web/src/x.tsx"), code: `const x = <div onKeyDown={k} />;` },
  ],
  invalid: [
    {
      filename: at("web/src/x.tsx"),
      code: `const x = <div onClick={go}>Go</div>;`,
      errors: [{ messageId: "role" }],
    },
    {
      filename: at("core/ui/custom/x.tsx"),
      code: `const x = <span onClick={go} className="cursor-pointer" />;`,
      errors: [{ messageId: "role" }],
    },
    {
      filename: at("features/a/ui/x.tsx"),
      code: `const x = <li onDoubleClick={go} />;`,
      errors: [{ messageId: "role" }],
    },
    {
      filename: at("web/src/x.tsx"),
      code: `const x = <a onClick={go}>Go</a>;`,
      errors: [{ messageId: "role" }],
    },
  ],
});
