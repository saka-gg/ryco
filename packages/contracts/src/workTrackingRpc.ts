/**
 * The work tracking RPCs: Atlassian and Linear connections, work items (Jira),
 * the Issues page's trackers and notes. Their method names stay in `WS_METHODS`
 * (`rpc.ts`).
 *
 * A group of its own so the app's boot never loads their schemas: the server
 * serves it with the rest (`WsApplicationRpcGroup`, `nodeRpc.ts`), and a client
 * builds this group's RPC client on the socket it already has with the first of
 * these calls (`lazyRpcGroup.ts` in `@ryco/client-runtime`).
 *
 * Exported as `@ryco/contracts/work-tracking-rpc`.
 *
 * @module workTrackingRpc
 */
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import {
  AtlassianConnectionError,
  AtlassianConnectionSummary,
  AtlassianDisconnectInput,
  AtlassianGetProjectLinkInput,
  AtlassianListResourcesInput,
  AtlassianProjectLink,
  AtlassianRefreshInput,
  AtlassianResourceSummary,
  AtlassianSaveManualBitbucketTokenInput,
  AtlassianSaveManualJiraTokenInput,
  AtlassianSaveProjectLinkInput,
  AtlassianStartOAuthInput,
  AtlassianStartOAuthResult,
} from "./atlassian.ts";
import { AuthRpcError } from "./auth.ts";
import {
  IssueDetail,
  IssueChange,
  IssueChangeScope,
  IssueTrackerError,
  IssuesAddCommentInput,
  IssuesGetInput,
  IssuesListInput,
  IssuesListResult,
  LinearConnectionError,
  LinearConnectionSummary,
  LinearSaveApiKeyInput,
} from "./issueTracker.ts";
import { NotesCommand, NotesError, NotesListInput, NotesSnapshot } from "./notes.ts";
import { EmptyRpcResult, WS_METHODS } from "./rpc.ts";
import {
  WorkItemAddCommentInput,
  WorkItemDetail,
  WorkItemEditCommentInput,
  WorkItemGetInput,
  WorkItemListInput,
  WorkItemListProjectsInput,
  WorkItemListTransitionsInput,
  WorkItemProject,
  WorkItemProviderError,
  WorkItemSearchInput,
  WorkItemSummary,
  WorkItemTransition,
  WorkItemTransitionInput,
  WorkItemUpdateInput,
} from "./workItems.ts";

export const WsNotesListRpc = Rpc.make(WS_METHODS.notesList, {
  payload: NotesListInput,
  success: NotesSnapshot,
  error: Schema.Union([NotesError, AuthRpcError]),
});

export const WsNotesCommandRpc = Rpc.make(WS_METHODS.notesCommand, {
  payload: NotesCommand,
  success: NotesSnapshot,
  error: Schema.Union([NotesError, AuthRpcError]),
});

export const WsAtlassianListConnectionsRpc = Rpc.make(WS_METHODS.atlassianListConnections, {
  payload: Schema.Struct({}),
  success: Schema.Array(AtlassianConnectionSummary),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianStartOAuthRpc = Rpc.make(WS_METHODS.atlassianStartOAuth, {
  payload: AtlassianStartOAuthInput,
  success: AtlassianStartOAuthResult,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianDisconnectRpc = Rpc.make(WS_METHODS.atlassianDisconnect, {
  payload: AtlassianDisconnectInput,
  success: EmptyRpcResult,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianRefreshRpc = Rpc.make(WS_METHODS.atlassianRefresh, {
  payload: AtlassianRefreshInput,
  success: AtlassianConnectionSummary,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianListResourcesRpc = Rpc.make(WS_METHODS.atlassianListResources, {
  payload: AtlassianListResourcesInput,
  success: Schema.Array(AtlassianResourceSummary),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianGetProjectLinkRpc = Rpc.make(WS_METHODS.atlassianGetProjectLink, {
  payload: AtlassianGetProjectLinkInput,
  success: Schema.NullOr(AtlassianProjectLink),
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianSaveProjectLinkRpc = Rpc.make(WS_METHODS.atlassianSaveProjectLink, {
  payload: AtlassianSaveProjectLinkInput,
  success: AtlassianProjectLink,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsAtlassianSaveManualBitbucketTokenRpc = Rpc.make(
  WS_METHODS.atlassianSaveManualBitbucketToken,
  {
    payload: AtlassianSaveManualBitbucketTokenInput,
    success: AtlassianConnectionSummary,
    error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
  },
);

export const WsAtlassianSaveManualJiraTokenRpc = Rpc.make(WS_METHODS.atlassianSaveManualJiraToken, {
  payload: AtlassianSaveManualJiraTokenInput,
  success: AtlassianConnectionSummary,
  error: Schema.Union([AtlassianConnectionError, AuthRpcError]),
});

export const WsIssuesSubscribeChangesRpc = Rpc.make(WS_METHODS.issuesSubscribeChanges, {
  payload: Schema.Struct({ scope: IssueChangeScope }),
  success: IssueChange,
  error: AuthRpcError,
  stream: true,
});

export const WsIssuesListRpc = Rpc.make(WS_METHODS.issuesList, {
  payload: IssuesListInput,
  success: IssuesListResult,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsIssuesGetRpc = Rpc.make(WS_METHODS.issuesGet, {
  payload: IssuesGetInput,
  success: IssueDetail,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsIssuesAddCommentRpc = Rpc.make(WS_METHODS.issuesAddComment, {
  payload: IssuesAddCommentInput,
  success: IssueDetail,
  error: Schema.Union([IssueTrackerError, AuthRpcError]),
});

export const WsLinearGetConnectionRpc = Rpc.make(WS_METHODS.linearGetConnection, {
  payload: Schema.Struct({}),
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsLinearSaveApiKeyRpc = Rpc.make(WS_METHODS.linearSaveApiKey, {
  payload: LinearSaveApiKeyInput,
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsLinearRemoveApiKeyRpc = Rpc.make(WS_METHODS.linearRemoveApiKey, {
  payload: Schema.Struct({}),
  success: LinearConnectionSummary,
  error: Schema.Union([LinearConnectionError, AuthRpcError]),
});

export const WsWorkItemsListRpc = Rpc.make(WS_METHODS.workItemsList, {
  payload: WorkItemListInput,
  success: Schema.Array(WorkItemSummary),
  error: WorkItemProviderError,
});

export const WsWorkItemsListProjectsRpc = Rpc.make(WS_METHODS.workItemsListProjects, {
  payload: WorkItemListProjectsInput,
  success: Schema.Array(WorkItemProject),
  error: WorkItemProviderError,
});

export const WsWorkItemsSearchRpc = Rpc.make(WS_METHODS.workItemsSearch, {
  payload: WorkItemSearchInput,
  success: Schema.Array(WorkItemSummary),
  error: WorkItemProviderError,
});

export const WsWorkItemsGetRpc = Rpc.make(WS_METHODS.workItemsGet, {
  payload: WorkItemGetInput,
  success: WorkItemDetail,
  error: WorkItemProviderError,
});

export const WsWorkItemsAddCommentRpc = Rpc.make(WS_METHODS.workItemsAddComment, {
  payload: WorkItemAddCommentInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsEditCommentRpc = Rpc.make(WS_METHODS.workItemsEditComment, {
  payload: WorkItemEditCommentInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsUpdateRpc = Rpc.make(WS_METHODS.workItemsUpdate, {
  payload: WorkItemUpdateInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkItemsListTransitionsRpc = Rpc.make(WS_METHODS.workItemsListTransitions, {
  payload: WorkItemListTransitionsInput,
  success: Schema.Array(WorkItemTransition),
  error: WorkItemProviderError,
});

export const WsWorkItemsTransitionRpc = Rpc.make(WS_METHODS.workItemsTransition, {
  payload: WorkItemTransitionInput,
  success: WorkItemDetail,
  error: Schema.Union([WorkItemProviderError, AuthRpcError]),
});

export const WsWorkTrackingRpcGroup = RpcGroup.make(
  WsNotesListRpc,
  WsNotesCommandRpc,
  WsAtlassianListConnectionsRpc,
  WsAtlassianStartOAuthRpc,
  WsAtlassianDisconnectRpc,
  WsAtlassianRefreshRpc,
  WsAtlassianListResourcesRpc,
  WsAtlassianGetProjectLinkRpc,
  WsAtlassianSaveProjectLinkRpc,
  WsAtlassianSaveManualBitbucketTokenRpc,
  WsAtlassianSaveManualJiraTokenRpc,
  WsIssuesSubscribeChangesRpc,
  WsIssuesListRpc,
  WsIssuesGetRpc,
  WsIssuesAddCommentRpc,
  WsLinearGetConnectionRpc,
  WsLinearSaveApiKeyRpc,
  WsLinearRemoveApiKeyRpc,
  WsWorkItemsListRpc,
  WsWorkItemsListProjectsRpc,
  WsWorkItemsSearchRpc,
  WsWorkItemsGetRpc,
  WsWorkItemsAddCommentRpc,
  WsWorkItemsEditCommentRpc,
  WsWorkItemsUpdateRpc,
  WsWorkItemsListTransitionsRpc,
  WsWorkItemsTransitionRpc,
);
