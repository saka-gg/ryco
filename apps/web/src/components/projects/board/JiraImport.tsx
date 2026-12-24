import { WS_METHODS, type EnvironmentId, type ProjectId } from "@ryco/contracts";
import { useState } from "react";
import { requireEnvironmentConnection } from "~/environments/runtime";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useWsConnectionStatusForEnvironment } from "~/rpc/wsConnectionState";
import { errorMessage } from "~/lib/errorMessage";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import type { BoardSource } from "./boardModel";
import { jiraBoard, jiraPageSize, jiraFileSize, parseJiraFile } from "./jiraBoard";

interface Props {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  onCopy: (source: BoardSource) => void;
  onCancel: () => void;
}

export function JiraImport(props: Props) {
  const access = useHostedRpcCapability(WS_METHODS.workItemsList, props.environmentId);
  const socket = useWsConnectionStatusForEnvironment(props.environmentId);
  const online = access.allowed && socket.phase === "connected";
  return (
    <Importer
      key={JSON.stringify([props.environmentId, props.projectId, socket.connectedAt, online])}
      {...props}
      online={online}
    />
  );
}

function Importer({
  environmentId,
  projectId,
  onCopy,
  onCancel,
  online,
}: Props & { online: boolean }) {
  const [preview, setPreview] = useState<BoardSource | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  async function load(read: () => Promise<BoardSource>) {
    setError("");
    setPreview(null);
    setLoading(true);
    try {
      setPreview(await read());
    } catch (cause) {
      setError(errorMessage(cause, "Could not read the Jira issues."));
    }
    setLoading(false);
  }
  function linked() {
    void load(async () => {
      const issues = await requireEnvironmentConnection(environmentId).client.workItems.list({
        projectId,
        state: "all",
        limit: jiraPageSize,
      });
      return jiraBoard(issues);
    });
  }
  function fileSelected(file: File) {
    void load(async () => {
      if (file.size > jiraFileSize) throw new Error("Choose a JSON file up to 5 MiB.");
      return parseJiraFile(await file.text());
    });
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto p-5">
      <div className="mx-auto max-w-2xl space-y-4 text-sm">
        <h2 className="text-lg font-semibold">Import from Jira</h2>
        <div className="space-y-2">
          <p className="text-muted-foreground">
            Preview up to {jiraPageSize} recently updated issues from this project’s Jira
            connection. Link Jira under Projects → Integrations.
          </p>
          <Button size="sm" variant="outline" disabled={!online || loading} onClick={linked}>
            Load linked issues
          </Button>
          {!online ? (
            <p className="text-xs text-muted-foreground">
              Jira access is unavailable on this device. You can still import a file.
            </p>
          ) : null}
        </div>
        <div className="space-y-2 border-y py-4">
          <label className="block font-medium">
            Or choose a Jira JSON file
            <Input
              className="mt-2"
              type="file"
              accept=".json,application/json"
              disabled={loading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) fileSelected(file);
              }}
            />
          </label>
          <p className="text-xs text-muted-foreground">
            Save a Jira REST search response containing issues and their fields as JSON. Files stay
            on this device. Jira Cloud links come from each issue’s self URL.
          </p>
        </div>
        {loading ? <p role="status">Reading Jira issues…</p> : null}
        {error ? (
          <p role="alert" className="wrap-anywhere text-destructive">
            {error}
          </p>
        ) : null}
        {preview ? (
          <div className="space-y-2">
            <h3 className="font-medium">
              {preview.viewTitle} · {preview.cards.length}{" "}
              {preview.cards.length === 1 ? "issue" : "issues"}
            </h3>
            <p className="text-xs text-muted-foreground wrap-anywhere">
              {preview.columns.join(" · ")}
            </p>
            <ul className="max-h-52 divide-y overflow-auto rounded-lg border">
              {preview.cards.map((card) => (
                <li key={card.id} className="p-2 wrap-anywhere">
                  <span>{card.title}</span>
                  <div className="text-xs text-muted-foreground">
                    {[card.status, card.priority, ...card.assignees].filter(Boolean).join(" · ")}
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Creates a board on the node, including private issues. Reuses matching tasks. Changes
              stay in Ryco. Edits stay in Ryco.
            </p>
          </div>
        ) : null}
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Cancel
          </Button>
          {preview ? (
            <Button size="sm" onClick={() => onCopy(preview)}>
              Copy {preview.cards.length} {preview.cards.length === 1 ? "issue" : "issues"}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
