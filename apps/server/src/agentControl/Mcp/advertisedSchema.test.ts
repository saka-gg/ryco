import { AGENT_CONTROL_CAPABILITIES, type AgentControlExternalIntegration } from "@ryco/contracts";
import { describe, expect, it } from "vitest";

import { externalDescriptorsFor } from "../ExternalMcp/tools.ts";
import { advertisedToolDescriptor } from "./advertisedSchema.ts";
import { INSPECTION_TOOL_DESCRIPTORS } from "./inspectionTools.ts";
import { AGENT_CONTROL_MCP_TOOL_DESCRIPTORS } from "./tools.ts";

describe("advertisedToolDescriptor", () => {
  it("drops the length bounds of identifiers and nothing else", () => {
    const descriptor = {
      name: "tool",
      description: "A tool.",
      inputSchema: {
        type: "object",
        properties: {
          requestId: { type: "string", minLength: 1, maxLength: 128 },
          node: { type: "string", minLength: 1, maxLength: 128, description: "A node." },
          expectedAttachedDeviceUdid: {
            oneOf: [{ type: "string", maxLength: 128 }, { type: "null" }],
          },
          messageIds: {
            type: "array",
            maxItems: 20,
            items: { type: "string", maxLength: 256 },
          },
          title: { type: "string", minLength: 1, maxLength: 200 },
          limit: { type: "integer", minimum: 1, maximum: 50 },
          entries: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                projectId: { type: "string", maxLength: 256 },
                prompt: { type: "string", minLength: 1, maxLength: 120000 },
              },
              required: ["projectId", "prompt"],
              additionalProperties: false,
            },
          },
        },
        required: ["requestId"],
        additionalProperties: false,
      },
    } as const;
    expect(advertisedToolDescriptor(descriptor)).toEqual({
      name: "tool",
      description: "A tool.",
      inputSchema: {
        type: "object",
        properties: {
          requestId: { type: "string" },
          node: { type: "string", description: "A node." },
          expectedAttachedDeviceUdid: { oneOf: [{ type: "string" }, { type: "null" }] },
          messageIds: { type: "array", maxItems: 20, items: { type: "string" } },
          title: { type: "string", minLength: 1, maxLength: 200 },
          limit: { type: "integer", minimum: 1, maximum: 50 },
          entries: {
            type: "array",
            minItems: 1,
            items: {
              type: "object",
              properties: {
                projectId: { type: "string" },
                prompt: { type: "string", minLength: 1, maxLength: 120000 },
              },
              required: ["projectId", "prompt"],
              additionalProperties: false,
            },
          },
        },
        required: ["requestId"],
        additionalProperties: false,
      },
    });
    // The catalogue's own descriptor is left as it was.
    expect(descriptor.inputSchema.properties.requestId.maxLength).toBe(128);
  });

  it("returns a descriptor without such bounds as it is, and a compacted one once", () => {
    const plain = {
      name: "plain",
      inputSchema: { type: "object", properties: { title: { type: "string", maxLength: 200 } } },
    };
    expect(advertisedToolDescriptor(plain)).toBe(plain);
    const bounded = {
      name: "bounded",
      inputSchema: { type: "object", properties: { threadId: { type: "string", maxLength: 256 } } },
    };
    expect(advertisedToolDescriptor(bounded)).toBe(advertisedToolDescriptor(bounded));
  });

  it("keeps every tool, parameter, requirement and non-identifier bound of both catalogues", () => {
    const integration = { capabilities: Object.values(AGENT_CONTROL_CAPABILITIES) };
    /** The schema with identifier bounds taken out by hand, to compare against. */
    const withoutBounds = (value: unknown, identifier = false): unknown => {
      if (Array.isArray(value)) return value.map((entry) => withoutBounds(entry, identifier));
      if (typeof value !== "object" || value === null) return value;
      const schema = value as Record<string, unknown>;
      return Object.fromEntries(
        Object.entries(schema)
          .filter(
            ([key]) => !(identifier && schema.type === "string" && /^(min|max)Length$/.test(key)),
          )
          .map(([key, entry]) => [
            key,
            key === "properties" && typeof entry === "object" && entry !== null
              ? Object.fromEntries(
                  Object.entries(entry).map(([name, property]) => [
                    name,
                    withoutBounds(
                      property,
                      /(?:Ids?|[uU]did)$|^(?:id|node|cursor|version)$/.test(name),
                    ),
                  ]),
                )
              : ["anyOf", "oneOf", "allOf", "items"].includes(key)
                ? withoutBounds(entry, identifier)
                : withoutBounds(entry),
          ]),
      );
    };
    const catalogues = [
      [...AGENT_CONTROL_MCP_TOOL_DESCRIPTORS, ...INSPECTION_TOOL_DESCRIPTORS],
      externalDescriptorsFor(integration),
    ];
    for (const catalogue of catalogues) {
      const advertised = catalogue.map(advertisedToolDescriptor);
      expect(advertised).toEqual(catalogue.map((tool) => withoutBounds(tool)));
      const text = JSON.stringify(advertised);
      expect(text.length).toBeLessThan(JSON.stringify(catalogue).length);
      expect(text).not.toMatch(/"(requestId|threadId|projectId|node)":\{[^}]*Length/);
    }
  });
});
