import type { ProjectScriptDraft } from "@ryco/client-runtime/projectSettings/scripts";
import {
  prepareActionDraft,
  projectActionEditor,
} from "@ryco/mobile-core/features/projectToolsSettings/model/projectToolsSettings";
import type { ProjectScript, ProjectScriptIcon } from "@ryco/contracts";
import { useState } from "react";
import { Alert, Modal, Pressable, ScrollView, Switch, View } from "react-native";

import { SymbolView } from "../../components/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/AppText";
import { ErrorBanner } from "../../components/ErrorBanner";
import { useThemeColor } from "../../lib/useThemeColor";
import { PROJECT_SCRIPT_SYMBOLS } from "./projectSettingsModel";

export interface ProjectScriptEditorTarget {
  /** The action being edited, or null to add one. */
  readonly script: ProjectScript | null;
}

/**
 * Add or edit one project action: its name, the command it runs, an icon and whether it sets up
 * new worktrees (only one does; turning it on here turns it off on the others). Keyboard
 * shortcuts are a desktop setting and are left as they are.
 */
export function ProjectScriptEditorSheet(props: {
  readonly visible: boolean;
  readonly target: ProjectScriptEditorTarget | null;
  /** Bumps on every open, so the fields start from the action again. */
  readonly token: number;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (draft: ProjectScriptDraft) => void;
  readonly onDelete: (script: ProjectScript) => void;
}) {
  return (
    <Modal
      visible={props.visible}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={props.onClose}
    >
      {props.target ? (
        <ScriptEditorBody
          key={props.token}
          script={props.target.script}
          busy={props.busy}
          error={props.error}
          onClose={props.onClose}
          onSave={props.onSave}
          onDelete={props.onDelete}
        />
      ) : (
        <View className="flex-1 bg-screen" />
      )}
    </Modal>
  );
}

function ScriptEditorBody(props: {
  readonly script: ProjectScript | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onClose: () => void;
  readonly onSave: (draft: ProjectScriptDraft) => void;
  readonly onDelete: (script: ProjectScript) => void;
}) {
  const { script } = props;
  const editor = projectActionEditor(script, props.busy);
  const [name, setName] = useState(editor.initial.name);
  const [command, setCommand] = useState(editor.initial.command);
  const [icon, setIcon] = useState<ProjectScriptIcon>(editor.initial.icon);
  const [runOnWorktreeCreate, setRunOnWorktreeCreate] = useState(
    editor.initial.runOnWorktreeCreate,
  );
  const [validationError, setValidationError] = useState<string | null>(null);
  const iconColor = useThemeColor("--color-icon");
  const selectedIconColor = useThemeColor("--color-primary-foreground");

  const save = () => {
    const prepared = prepareActionDraft({ name, command, icon, runOnWorktreeCreate });
    setValidationError(prepared.error);
    if (prepared.draft) props.onSave(prepared.draft);
  };

  const confirmDelete = () => {
    if (!script || !editor.removal) return;
    Alert.alert(editor.removal.title, editor.removal.detail, [
      { text: editor.cancel, style: "cancel" },
      { text: editor.removal.confirm, style: "destructive", onPress: () => props.onDelete(script) },
    ]);
  };

  const error = validationError ?? props.error;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      className="flex-1 bg-screen"
      contentContainerStyle={{ padding: 20, gap: 18, paddingBottom: 48 }}
    >
      <View className="flex-row items-center gap-3">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={editor.cancel}
          className="h-11 min-w-11 items-center justify-center rounded-full px-2 active:bg-subtle"
          onPress={props.onClose}
        >
          <Text className="font-ryco-medium text-base text-foreground">{editor.cancel}</Text>
        </Pressable>
        <Text className="flex-1 text-center text-lg font-ryco-bold text-foreground">
          {editor.title}
        </Text>
        <View className="h-11 min-w-11" />
      </View>

      {error ? <ErrorBanner message={error} /> : null}

      <View className="gap-2">
        <Text className="px-1 text-sm font-ryco-medium text-foreground-muted">{editor.name}</Text>
        <AppTextInput
          accessibilityLabel={editor.nameLabel}
          autoFocus={script === null}
          value={name}
          onChangeText={setName}
          placeholder={editor.nameHint}
          returnKeyType="next"
        />
      </View>

      <View className="gap-2">
        <Text className="px-1 text-sm font-ryco-medium text-foreground-muted">
          {editor.command}
        </Text>
        <AppTextInput
          accessibilityLabel={editor.command}
          value={command}
          onChangeText={setCommand}
          placeholder={editor.commandHint}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          multiline
          className="min-h-24 font-mono text-sm"
          textAlignVertical="top"
        />
      </View>

      <View className="gap-2">
        <Text className="px-1 text-sm font-ryco-medium text-foreground-muted">{editor.icon}</Text>
        <View accessibilityRole="radiogroup" className="flex-row flex-wrap gap-2">
          {editor.icons.map((entry) => {
            const selected = entry.id === icon;
            return (
              <Pressable
                key={entry.id}
                accessibilityRole="radio"
                accessibilityLabel={entry.label}
                accessibilityState={{ checked: selected }}
                onPress={() => setIcon(entry.id)}
                className={`h-11 flex-row items-center gap-2 rounded-full px-4 ${
                  selected ? "bg-primary" : "bg-card active:bg-card-alt"
                }`}
              >
                <SymbolView
                  name={PROJECT_SCRIPT_SYMBOLS[entry.id]}
                  size={15}
                  tintColor={(selected ? selectedIconColor : iconColor) as string}
                  type="monochrome"
                />
                <Text
                  className={`text-sm font-ryco-medium ${
                    selected ? "text-primary-foreground" : "text-foreground"
                  }`}
                >
                  {entry.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <View className="flex-row items-center gap-3 rounded-2xl border border-border bg-card px-4 py-3">
        <View className="min-w-0 flex-1">
          <Text className="text-[17px] text-foreground">{editor.setup}</Text>
          <Text className="mt-0.5 text-xs text-foreground-muted">{editor.setupDetail}</Text>
        </View>
        <Switch
          accessibilityLabel={editor.setup}
          value={runOnWorktreeCreate}
          onValueChange={setRunOnWorktreeCreate}
        />
      </View>

      <Pressable
        accessibilityRole="button"
        disabled={props.busy}
        onPress={save}
        className="h-12 items-center justify-center rounded-full bg-primary px-5 active:opacity-80 disabled:opacity-40"
      >
        <Text className="text-base font-ryco-bold text-primary-foreground">{editor.save}</Text>
      </Pressable>
      {editor.removal ? (
        <Pressable
          accessibilityRole="button"
          disabled={props.busy}
          onPress={confirmDelete}
          className="h-12 items-center justify-center rounded-full px-5 active:bg-subtle disabled:opacity-40"
        >
          <Text className="text-base font-ryco-bold text-danger-foreground">
            {editor.removal.label}
          </Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}
