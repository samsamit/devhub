import { defineVerb, VerbFailure } from "@dev-hub/core";
import { z } from "zod";
import { emitChanged, WritableScope } from "../edit.ts";
import { livePlaces, type HarnessPlaces } from "../places.ts";
import { projectId, projectPath } from "../project.ts";
import { readSetting, setSetting } from "../settings-edit.ts";

/**
 * Keys whose values decide what agents may do, or what runs without asking (setting
 * proposals): setting or removing one widens, as removing a deny rule or a sandbox does.
 */
const WIDENING =
  /^(permissions|hooks|env|mcpServers|enabledMcpjsonServers|disabledMcpjsonServers|enableAllProjectMcpServers|enabledPlugins|extraKnownMarketplaces|apiKeyHelper|awsAuthRefresh|awsCredentialExport|otelHeadersHelper|statusLine|sandbox|additionalDirectories|disableBypassPermissionsMode|disableAllHooks)(\.|$)/;
const COMMANDS =
  /^(hooks|apiKeyHelper|statusLine|awsAuthRefresh|awsCredentialExport|otelHeadersHelper)(\.|$)/;

const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v, null, 2));

export const setSettingVerb = (places: () => HarnessPlaces) =>
  defineVerb({
    name: "harness.setSetting",
    risk: "approve",
    scope: { project: "projectId" },
    description:
      "Sets or removes one value in one Claude Code settings file: ~/.claude/settings.json " +
      "(scope user), .claude/settings.json (project) or .claude/settings.local.json (local); " +
      "the managed policy is never changed. The file is edited in place: other keys and their " +
      "order stay, a missing file is created, and the file is replaced in one step. Pass " +
      "`expected` to refuse the change if the value moved since you read it. A list " +
      "(permissions.allow, a hook list) is set whole, so pass every item that file should " +
      "keep. Refused when the file isn't valid " +
      "JSON or the new value fails Claude Code's settings schema. Settings decide what agents " +
      "may do, so only the user may call it.",
    input: z.object({
      projectId,
      scope: WritableScope.describe(
        "Which settings file: user (~/.claude/settings.json), project (.claude/settings.json) " +
          "or local (.claude/settings.local.json).",
      ),
      key: z
        .string()
        .min(1)
        .describe("The setting's dotted path, as harness.settings names it: model, env.FOO."),
      value: z
        .unknown()
        .optional()
        .describe("The new value, any JSON (a string, a list, an object); needed unless remove."),
      remove: z.boolean().optional().describe("True to remove the key from that file instead."),
      expected: z
        .object({
          value: z
            .unknown()
            .optional()
            .describe(
              "The value that file held for the key; left out when it held none " +
                "(or an empty list).",
            ),
        })
        .optional()
        .describe(
          "What you saw in that file for this key (e.g. a permissions.allow list before adding " +
            "to it); the change is refused when the file holds something else now, so items " +
            "Claude Code added since aren't lost. Leave out to write regardless.",
        ),
    }),
    output: z.object({ path: z.string().describe("Absolute path of the settings file changed.") }),
    // An agent may propose a value (settings.propose, ADR 0016): the person sees the file and
    // the JSON before and after, verbatim; permissions, hooks, env and MCP keys widen.
    proposable: {
      setting: (input) => `harness.setting:${input.projectId}:${input.scope}:${input.key}`,
      describe: async (input, ctx) => {
        if (!input.remove && input.value === undefined) {
          throw new VerbFailure("give a value to set, or remove: true");
        }
        // ~/.claude/settings.json reaches every project and the person's own claude: beyond
        // the project a proposal is about (spec 1.2). env may hold secrets the card and the
        // proposer would see.
        if (input.scope === "user") {
          throw new VerbFailure(
            "a user-scope setting reaches every project, so it can't be proposed; propose it " +
              "for this project (scope project or local), or ask the user",
          );
        }
        if (/^env(\.|$)/.test(input.key)) {
          throw new VerbFailure(
            "env values may hold secrets, so they can't be proposed; ask the user to set it",
          );
        }
        const { path, value } = await readSetting(
          await projectPath(ctx, input.projectId),
          places(),
          input.scope,
          input.key,
        );
        return {
          title: `Claude Code setting ${input.key}`,
          fields: [
            { label: "File", current: path, proposed: path, kind: "path" },
            {
              label: input.key,
              current: json(value),
              proposed: input.remove ? null : json(input.value),
              kind: COMMANDS.test(input.key) ? "command" : "text",
              widens: WIDENING.test(input.key),
            },
          ],
        };
      },
      // It writes only over the value the card showed: one changed since is refused.
      withPins: (input, fields) => {
        const shown = fields[1]?.current;
        return { ...input, expected: shown == null ? {} : { value: JSON.parse(shown) } };
      },
    },
    run: async (input, ctx) => {
      if (!input.remove && input.value === undefined) {
        throw new VerbFailure("give a value to set, or remove: true");
      }
      const path = await setSetting(
        await projectPath(ctx, input.projectId),
        await livePlaces(ctx, places()),
        input.scope,
        input.key,
        input.remove ? { remove: true } : { value: input.value },
        input.expected,
      );
      emitChanged(ctx, input.projectId, path, "edited");
      return { path };
    },
  });
