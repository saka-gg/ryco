import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, type NodeLinkList } from "@ryco/contracts/node-links";
import { describe, expect, it } from "vitest";

import { formatLinkList, formatLinkResult, linksNaming } from "./links.ts";

const LAPTOP = EnvironmentId.make("env-laptop");
const MINI = EnvironmentId.make("env-mini");
const OUT = NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa");
const IN = NodeLinkId.make("link_bbbbbbbbbbbbbbbbbbbb");

const list: NodeLinkList = {
  outbound: [
    {
      linkId: OUT,
      peerEnvironmentId: MINI,
      peerLabel: "Mac mini",
      role: "operator",
      agentWrites: "ask",
      transports: ["direct"],
      createdAt: "2026-12-12T10:00:00.000Z",
      lastConnectedAt: "2026-12-12T10:05:00.000Z",
    },
  ],
  inbound: [
    {
      linkId: IN,
      peerEnvironmentId: MINI,
      peerLabel: "Mac mini",
      role: "viewer",
      createdAt: "2026-12-12T10:00:00.000Z",
    },
  ],
};

describe("ryco link", () => {
  it("lists both directions, from this node's point of view", () => {
    expect(formatLinkList(list, "Laptop")).toBe(
      [
        "Laptop → Mac mini  operator, agents ask first  (last connected 2026-12-12T10:05:00.000Z)",
        "Mac mini → Laptop  viewer  (waiting to be redeemed)",
      ].join("\n"),
    );
    expect(formatLinkList({ outbound: [], inbound: [] }, "Laptop")).toContain("No links");
  });

  it("finds a node's links by name, whatever the case, or by id", () => {
    expect(linksNaming(list, "mac MINI").outbound.map((link) => link.linkId)).toEqual([OUT]);
    expect(linksNaming(list, MINI).inbound.map((link) => link.linkId)).toEqual([IN]);
    expect(linksNaming(list, "Mac").outbound).toEqual([]);
  });

  it("reports each direction and fails when one did not link", () => {
    const result = formatLinkResult(
      {
        aToB: {
          direction: "aToB",
          actingEnvironmentId: LAPTOP,
          targetEnvironmentId: MINI,
          linkId: OUT,
          status: "linked",
          link: list.outbound[0]!,
        },
        bToA: {
          direction: "bToA",
          actingEnvironmentId: MINI,
          targetEnvironmentId: LAPTOP,
          linkId: IN,
          status: "failed",
          step: "add",
          reason: "unreachable",
          message: "This node cannot reach Laptop.",
        },
      },
      { [LAPTOP]: "Laptop", [MINI]: "Mac mini" },
    );
    expect(result.ok).toBe(false);
    expect(result.text).toBe(
      [
        "Laptop → Mac mini: linked (operator, agents ask first)",
        "Mac mini → Laptop: not linked: This node cannot reach Laptop.",
      ].join("\n"),
    );
  });
});
