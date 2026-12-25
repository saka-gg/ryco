import { mobileKV } from "../../../platform/kv";
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Pressable, View } from "react-native";
import type { EnvironmentId, ProviderInstanceId } from "@ryco/contracts";
import { getResetCreditController } from "@ryco/client-runtime/usage";
import {
  createResetCreditApi,
  describeResetCredits,
  type ResetCreditAction,
} from "@ryco/mobile-core/features/usage/model/resetCreditsPresentation";
import { readRpcClient } from "../../../connection/environmentApi";
import { uuidv4 } from "../../../lib/uuid";
import { AppText as Text } from "../../../components/AppText";
import { Note } from "./StatisticsParts";

export function CodexResetCredits({
  environmentId,
  instanceId,
  allowed,
  onRefresh,
}: {
  environmentId: EnvironmentId;
  instanceId: ProviderInstanceId;
  allowed: boolean;
  onRefresh?: (() => void) | undefined;
}) {
  const controller = getResetCreditController(environmentId, instanceId, uuidv4, mobileKV);
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  const current = useRef({ allowed, controller });
  useLayoutEffect(() => {
    current.current = { allowed, controller };
    return () => {
      current.current.allowed = false;
    };
  }, [allowed, controller]);
  const ready = () => current.current.allowed && current.current.controller === controller;
  const api = useMemo(
    () => createResetCreditApi(() => readRpcClient(environmentId), onRefresh),
    [environmentId, onRefresh],
  );
  const apiRef = useRef(api);
  useLayoutEffect(() => {
    apiRef.current = api;
  }, [api]);
  useEffect(() => {
    if (allowed)
      void controller.load(
        apiRef.current,
        () => current.current.allowed && current.current.controller === controller,
      );
    else controller.disconnect();
  }, [allowed, controller]);
  const credits = describeResetCredits(state, allowed);
  const run = (action: ResetCreditAction) => {
    if (action === "request") controller.requestConfirmation(allowed);
    else if (action === "cancel") controller.cancel();
    else if (action === "confirm") void controller.confirm(apiRef.current, ready);
    else void controller.load(apiRef.current, ready);
  };
  const buttons = credits.buttons.map(({ action, label, isEnabled }) => (
    <ResetCreditButton
      key={label}
      label={label}
      disabled={!isEnabled}
      onPress={() => run(action)}
    />
  ));
  return (
    <View className="gap-2">
      <Text className="text-sm font-ryco-bold text-foreground">{credits.title}</Text>
      {credits.notes.map((note) => (
        <Note key={note}>{note}</Note>
      ))}
      {credits.confirmation === null ? null : (
        <View accessibilityRole="alert">
          <Note>{credits.confirmation}</Note>
        </View>
      )}
      {buttons}
    </View>
  );
}

function ResetCreditButton({
  label,
  disabled,
  onPress,
}: {
  label: string;
  disabled: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className="min-h-11 justify-center rounded-lg bg-card-alt px-3"
    >
      <Text className={disabled ? "text-foreground-muted" : "text-foreground"}>{label}</Text>
    </Pressable>
  );
}
