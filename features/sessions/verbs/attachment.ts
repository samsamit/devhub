import { defineVerb } from "@dev-hub/core";
import { z } from "zod";
import { Attachment } from "../chat.ts";
import type { HostOf } from "../host.ts";

export const attachment = (hostOf: HostOf) =>
  defineVerb({
    name: "sessions.attachment",
    scope: "beyond",
    risk: "read",
    description:
      "Returns an image the user sent with a message (from a user item's attachments) as a " +
      "data URL, for showing it. Reads only.",
    input: z.object({
      id: z.string().min(1).describe("The attachment's id, from a user item."),
    }),
    output: z.object({
      mediaType: Attachment.shape.mediaType,
      dataUrl: z.string().describe("The image as data:<mediaType>;base64,<bytes>."),
    }),
    run: async ({ id }, ctx) => hostOf(ctx).attachment(id),
  });
