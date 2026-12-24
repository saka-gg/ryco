import type { EnvironmentId, GitHubProjectBoardSnapshot, ProjectId } from "@ryco/contracts";
import * as Schema from "effect/Schema";
import { Columns3Icon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { errorMessage } from "~/lib/errorMessage";
import { openExternalLink } from "~/lib/openExternalLink";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { canonicalViewUrl } from "./boardModel";
import { BoardSelect } from "./BoardSelect";
import { BoardColumns, type PreviewOptions } from "./BoardColumns";
import { readBoard, useBoardConnection } from "./boardConnection";

const Mapping = Schema.Struct({ url: Schema.String, priority: Schema.String, date: Schema.String });
type CopyProps = { onCopy?: ((board: GitHubProjectBoardSnapshot) => void) | undefined };
type Mapping = typeof Mapping.Type;
const empty: Mapping = { url: "", priority: "", date: "" };

function Configure(props: {
  mapping: Mapping;
  save: (mapping: Mapping) => void;
  cancel?: () => void;
}) {
  const [url, setUrl] = useState(props.mapping.url);
  const [error, setError] = useState(false);
  return (
    <form
      className="mx-auto w-full max-w-xl p-6"
      onSubmit={(event) => {
        event.preventDefault();
        const canonical = canonicalViewUrl(url);
        if (!canonical) {
          setError(true);
          return;
        }
        props.save(props.mapping.url === canonical ? props.mapping : { ...empty, url: canonical });
      }}
    >
      <Columns3Icon aria-hidden className="mb-3 size-6 text-muted-foreground" />
      <h2 className="text-lg font-semibold">Connect a GitHub board</h2>
      <p className="mt-1 mb-4 text-sm text-muted-foreground">
        Open the saved board view in GitHub Projects and paste its URL. Only issues and pull
        requests that the selected device can read are shown. No Ryco tasks are created.
      </p>
      <label className="block text-sm font-medium">
        GitHub project view URL
        <Input
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setError(false);
          }}
          placeholder="https://github.com/orgs/example/projects/1/views/2"
          type="url"
          required
          spellCheck={false}
          autoComplete="off"
          className="mt-1"
          aria-invalid={error}
        />
      </label>
      {error ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          Use an https://github.com/orgs/… or /users/… project URL ending in
          /projects/NUMBER/views/NUMBER.
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="submit">Open board</Button>
        {props.cancel ? (
          <Button type="button" variant="outline" onClick={props.cancel}>
            Cancel
          </Button>
        ) : null}
        {props.mapping.url ? (
          <Button type="button" variant="ghost" onClick={() => props.save(empty)}>
            Forget board
          </Button>
        ) : null}
      </div>
    </form>
  );
}

type ReadState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; board: GitHubProjectBoardSnapshot };

function FieldPicker(props: {
  label: string;
  value: string;
  names: readonly string[];
  fallback: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {props.label}
      <BoardSelect
        label={props.label}
        value={props.value}
        onChange={props.onChange}
        options={[
          { value: "", label: "Default (" + props.fallback + ")" },
          ...props.names.map((name) => ({ value: name, label: name })),
        ]}
      />
    </div>
  );
}

function ReadView({
  environmentId,
  mapping,
  onMap,
  options,
  onChange,
  onCopy,
}: CopyProps & {
  environmentId: EnvironmentId;
  mapping: Mapping;
  onMap: (m: Mapping) => void;
  options: PreviewOptions;
  onChange: (options: PreviewOptions) => void;
}) {
  const [read, setRead] = useState<ReadState>({ kind: "loading" });
  useEffect(() => {
    let current = true;
    async function run() {
      try {
        const board = await readBoard(environmentId, {
          viewUrl: mapping.url,
          ...(mapping.priority ? { priorityField: mapping.priority } : {}),
          ...(mapping.date ? { dateField: mapping.date } : {}),
        });
        if (current) setRead({ kind: "ready", board });
      } catch (error) {
        if (current)
          setRead({
            kind: "error",
            message: errorMessage(error, "The board could not be read."),
          });
      }
    }
    void run();
    return () => {
      current = false;
    };
  }, [environmentId, mapping.url, mapping.priority, mapping.date]);
  if (read.kind === "loading")
    return (
      <p role="status" className="px-4 py-8 text-sm text-muted-foreground">
        Reading the saved view from GitHub…
      </p>
    );
  if (read.kind === "error")
    return (
      <div role="alert" className="max-w-2xl p-4">
        <h2 className="text-sm font-semibold">Board unavailable</h2>
        <p className="mt-1 text-sm wrap-anywhere text-muted-foreground">{read.message}</p>
        <p className="mt-2 text-xs text-muted-foreground">
          Check the saved view and the GitHub account on this device. Refresh to try again. No
          previous cards are shown.
        </p>
      </div>
    );
  const { board } = read;
  return (
    <>
      <div className="space-y-1 px-4 py-3">
        <h2 className="text-base font-semibold wrap-anywhere">
          {board.title}{" "}
          <span className="font-normal text-muted-foreground">/ {board.viewTitle}</span>
        </h2>
        <p className="text-xs text-muted-foreground">
          Read as {board.viewer} · Last synced{" "}
          <time dateTime={board.syncedAt}>{new Date(board.syncedAt).toLocaleString()}</time>
        </p>
        {board.notices.map((notice) => (
          <p key={notice} className="text-xs wrap-anywhere text-muted-foreground">
            {notice}
          </p>
        ))}
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="cursor-pointer">Map custom fields</summary>
          <div className="mt-2 flex flex-wrap gap-3">
            <FieldPicker
              label="Priority field"
              fallback="Priority"
              value={mapping.priority}
              names={board.singleSelectFields}
              onChange={(priority) => onMap({ ...mapping, priority })}
            />
            <FieldPicker
              label="Due date field"
              fallback="Due date"
              value={mapping.date}
              names={board.dateFields}
              onChange={(date) => onMap({ ...mapping, date })}
            />
          </div>
        </details>
      </div>
      {onCopy ? (
        <div className="flex items-center gap-3 px-4 pb-2">
          <Button size="sm" onClick={() => onCopy(board)}>
            Copy {board.cards.length} cards
          </Button>
          <p className="text-xs text-muted-foreground">
            Creates a board on the node, including private cards. Reuses matching tasks. Changes
            stay in Ryco.
          </p>
        </div>
      ) : null}
      <BoardColumns options={options} onChange={onChange} snapshot={board} />
    </>
  );
}

function ScopedBoard({
  environmentId,
  storageKey,
  onCopy,
}: CopyProps & {
  environmentId: EnvironmentId;
  storageKey: string;
}) {
  // Save the explicit locator and field choices only. Never persist a snapshot or card.
  const [mapping, setMapping] = useLocalStorage(storageKey, empty, Mapping);
  const [editing, setEditing] = useState(false);
  const [options, setOptions] = useState<PreviewOptions>({ filter: "all", order: "github" });
  const [revision, setRevision] = useState(0);
  const [hidden, setHidden] = useState(() => document.visibilityState === "hidden");
  useEffect(() => {
    const hide = () => setHidden(true);
    const show = () => {
      setHidden(document.visibilityState === "hidden");
      setRevision((n) => n + 1);
    };
    const visibility = () => (document.visibilityState === "hidden" ? hide() : show());
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("blur", hide);
    window.addEventListener("focus", show);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("blur", hide);
      window.removeEventListener("focus", show);
    };
  }, []);
  const url = canonicalViewUrl(mapping.url);
  const onMap = (next: Mapping) => {
    if (next.url !== mapping.url || next.priority !== mapping.priority)
      setOptions({ filter: "all", order: "github" });
    setMapping(next);
    setEditing(false);
  };
  if (!url || editing)
    return (
      <Configure
        mapping={mapping}
        save={onMap}
        {...(url ? { cancel: () => setEditing(false) } : {})}
      />
    );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2">
        <span className="mr-auto inline-flex items-center gap-2 text-sm font-medium">
          <Columns3Icon aria-hidden className="size-4" /> GitHub Projects{" "}
          <span className="rounded border border-border px-1 text-xs font-normal text-muted-foreground">
            Read-only
          </span>
        </span>
        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(true)}>
          Change board
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => openExternalLink(url, "Unable to open the view on GitHub")}
        >
          <ExternalLinkIcon aria-hidden />
          GitHub
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={() => setRevision((n) => n + 1)}>
          <RefreshCwIcon aria-hidden />
          Refresh
        </Button>
      </div>
      {hidden ? (
        <p role="status" className="p-4 text-sm text-muted-foreground">
          Return to this window to refresh the board.
        </p>
      ) : (
        <ReadView
          onCopy={onCopy}
          key={JSON.stringify([mapping.url, mapping.priority, mapping.date, revision])}
          environmentId={environmentId}
          mapping={mapping}
          options={options}
          onChange={setOptions}
          onMap={onMap}
        />
      )}
    </div>
  );
}

export default function GitHubBoard({
  environmentId,
  projectId,
  onCopy,
}: CopyProps & {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const session = useBoardConnection(environmentId);
  if (session.unavailable || !session.owner)
    return (
      <p role="status" className="p-5 text-sm text-muted-foreground">
        {session.unavailable ?? "Sign in to this device to read its board."}
      </p>
    );
  const storageKey = `ryco:github-board:v1:${JSON.stringify([session.owner, environmentId, projectId])}`;
  return (
    <ScopedBoard
      onCopy={onCopy}
      key={JSON.stringify([storageKey, session.generation])}
      storageKey={storageKey}
      environmentId={environmentId}
    />
  );
}
