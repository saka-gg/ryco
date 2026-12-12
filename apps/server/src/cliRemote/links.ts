/**
 * `ryco link`: linking this node with a paired remote, listing and removing links
 * (`docs/linked-nodes.md`). The linking itself is the apps' own (`linkNodes` in
 * `@ryco/client-runtime/nodeLinks`), run over two RPC clients: this node's, as a
 * short-lived owner session, and the remote's, whose pairing must be an owner's.
 */
import type { EnvironmentId } from "@ryco/contracts";
import {
  NODE_LINK_WS_METHODS,
  type NodeLinkAgentWrites,
  type NodeLinkList,
  type NodeLinkRole,
} from "@ryco/contracts/node-links";
import {
  type LinkDirectionOutcome,
  type LinkNodesResult,
  linkNodes,
  type NodeLinksApi,
} from "@ryco/client-runtime/nodeLinks";
import { randomBytes } from "node:crypto";
import { Cause, Effect, Exit } from "effect";

import type { CliRemoteRpcClient } from "./remotes.ts";

/** Calls a node's link RPCs as promises, failing with the node's own error. */
export const nodeLinksApiOf = (client: CliRemoteRpcClient): NodeLinksApi => {
  const run = async <A, E>(effect: Effect.Effect<A, E>): Promise<A> => {
    const exit = await Effect.runPromiseExit(effect);
    if (Exit.isSuccess(exit)) return exit.value;
    throw Cause.squash(exit.cause);
  };
  return {
    list: () => run(client[NODE_LINK_WS_METHODS.list]({})),
    prepareOutbound: (input) => run(client[NODE_LINK_WS_METHODS.prepareOutbound](input)),
    prepareInbound: (input) => run(client[NODE_LINK_WS_METHODS.prepareInbound](input)),
    addOutbound: (input) => run(client[NODE_LINK_WS_METHODS.addOutbound](input)),
    updateOutbound: (input) => run(client[NODE_LINK_WS_METHODS.updateOutbound](input)),
    remove: (input) => run(client[NODE_LINK_WS_METHODS.remove](input)),
  };
};

export interface CliLinkSide {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly client: CliRemoteRpcClient;
  /** The address this CLI reaches the node by, offered to the other node as well. */
  readonly endpoint?: { readonly httpBaseUrl: string; readonly wsBaseUrl: string };
}

export const runLinkAdd = (input: {
  readonly here: CliLinkSide;
  readonly remote: CliLinkSide;
  readonly roleOnRemote: NodeLinkRole;
  readonly roleHere: NodeLinkRole;
  readonly agentWrites: NodeLinkAgentWrites;
  readonly twoWay: boolean;
}): Promise<LinkNodesResult> =>
  linkNodes({
    a: {
      environmentId: input.here.environmentId,
      label: input.here.label,
      api: nodeLinksApiOf(input.here.client),
    },
    b: {
      environmentId: input.remote.environmentId,
      label: input.remote.label,
      api: nodeLinksApiOf(input.remote.client),
      // The remote's address as this machine reaches it; this node runs on this machine.
      ...(input.remote.endpoint === undefined ? {} : { extraEndpoints: [input.remote.endpoint] }),
    },
    roleOnB: input.roleOnRemote,
    roleOnA: input.roleHere,
    agentWritesOnB: input.agentWrites,
    agentWritesOnA: input.agentWrites,
    twoWay: input.twoWay,
    randomBytes: (length) => new Uint8Array(randomBytes(length)),
  });

const describeOutcome = (
  outcome: LinkDirectionOutcome,
  labels: Readonly<Record<string, string>>,
): string => {
  const acting = labels[outcome.actingEnvironmentId] ?? outcome.actingEnvironmentId;
  const target = labels[outcome.targetEnvironmentId] ?? outcome.targetEnvironmentId;
  return outcome.status === "linked"
    ? `${acting} → ${target}: linked (${outcome.link.role}, agents ${
        outcome.link.agentWrites === "ask" ? "ask first" : "act without asking"
      })`
    : `${acting} → ${target}: not linked: ${outcome.message}`;
};

/** One line per direction; the exit status is a failure when any direction failed. */
export function formatLinkResult(
  result: LinkNodesResult,
  labels: Readonly<Record<string, string>>,
): { readonly text: string; readonly ok: boolean } {
  const outcomes = [result.aToB, ...(result.bToA === null ? [] : [result.bToA])];
  return {
    text: outcomes.map((outcome) => describeOutcome(outcome, labels)).join("\n"),
    ok: outcomes.every((outcome) => outcome.status === "linked"),
  };
}

export function formatLinkList(list: NodeLinkList, selfLabel: string): string {
  if (list.outbound.length === 0 && list.inbound.length === 0) {
    return "No links. Link this node with a paired remote: `ryco link add <remote>`.";
  }
  const lines: Array<string> = [];
  for (const link of list.outbound) {
    const state =
      link.lastError !== undefined
        ? `last error: ${link.lastError}`
        : link.lastConnectedAt !== undefined
          ? `last connected ${link.lastConnectedAt}`
          : "not connected yet";
    lines.push(
      `${selfLabel} → ${link.peerLabel}  ${link.role}, agents ${
        link.agentWrites === "ask" ? "ask first" : "act without asking"
      }  (${state})`,
    );
  }
  for (const link of list.inbound) {
    lines.push(
      `${link.peerLabel} → ${selfLabel}  ${link.role}${link.redeemedAt === undefined ? "  (waiting to be redeemed)" : ""}`,
    );
  }
  return lines.join("\n");
}

/** The links naming a node, by label (case-insensitive) or environment id. */
export function linksNaming(list: NodeLinkList, node: string) {
  const wanted = node.trim().toLowerCase();
  const matches = (link: { readonly peerLabel: string; readonly peerEnvironmentId: string }) =>
    link.peerEnvironmentId === node || link.peerLabel.toLowerCase() === wanted;
  return {
    outbound: list.outbound.filter(matches),
    inbound: list.inbound.filter(matches),
  };
}
