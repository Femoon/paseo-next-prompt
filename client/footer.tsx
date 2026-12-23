import { previewAndroidPrompt } from "./android";
import { useLayoutEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  defineTranslations, useTranslation, useAgent, useComposers, useSubscription, useSettings,
  type PluginChatFooterItemProps, type PluginClientContext,
} from "@getpaseo/plugin/client";
import { interaction, preferences, predictions, type PredictionEvent, type InteractionAction } from "../shared/settings";
import { feedback } from "./messages";
import { showPending, showSuggestion } from "./feedback";
import type { Preferences } from "../shared/settings";
import { mountGhost } from "./ghost";

const messages = defineTranslations({
  resources: {
    en: {
      hint: "Tab or Right Arrow accepts, then cycles. Up and Down switch choices. Escape exits and keeps the draft.",
      all: "All", draft: "Add to draft", dismiss: "Dismiss", settings: "Prediction settings",
      invalidModel: "Check the prediction model and reasoning effort.",
      missingConnection: "No compatible API configuration. Check the host settings or choose Original.",
      gatewayChanged: "The gateway changed. Review the new destination before sending more predictions.",
      authFailed: "The gateway rejected authorization. Check the host API credentials.",
      rateLimited: "The gateway is rate limiting predictions. Try again later.",
      directFailed: "Direct prediction failed. Check the gateway, model and reasoning effort.",
    },
    "zh-CN": {
      hint: "Tab 或右方向键采纳，再按切换。上下方向键切换已采纳的候选。Esc 退出并保留草稿。",
      all: "全部", draft: "点击采纳", dismiss: "忽略", settings: "预测设置",
      invalidModel: "请检查预测模型和思考等级。",
      missingConnection: "未找到兼容的 API 配置，请检查主机配置或选择原始方式。",
      gatewayChanged: "网关已变更，请在预测设置中确认新地址后继续。",
      authFailed: "网关拒绝了请求，请检查主机上的 API 凭据。",
      rateLimited: "网关已限流，请稍后再试。",
      directFailed: "直连预测失败，请检查网关、模型和思考等级。",
    },
  },
});

type Props = PluginChatFooterItemProps & { client: PluginClientContext };

export function Footer(props: Props) {
  const { agentId } = props;
  const settings = useSettings(preferences);
  const [composer] = useComposers({ agentId });
  const agent = useAgent(agentId);
  if (settings.status !== "ready" || !settings.values.enabled || !composer ||
      !agent || agent.background || agent.parentAgentId || agent.attentionReason === "permission") {
    return null;
  }
  return <Suggestion {...props} values={settings.values} idle={agent.status === "idle"} draft={composer.prompt} />;
}

type SuggestionProps = Props & { idle: boolean; draft: string; values: Preferences };

function Suggestion({ values, agentId, theme, client, idle, layout, draft }: SuggestionProps) {
  const [event, setEvent] = useState<PredictionEvent>({ type: "clear" });
  const [position, setPosition] = useState({ turnId: "", index: 0 });
  const index = event.type === "suggest" && position.turnId === event.turnId ? position.index : 0;
  const text = event.type === "suggest" ? event.choices[index] : "";
  const counter = event.type === "suggest" && event.choices.length > 1
    ? `${index + 1}/${event.choices.length}` : "";
  const nativeSpace = layout.platform !== "web" && draft === " ";
  const subscribed = draft === "" || event.type === "suggest";
  const [live, setLive] = useState(false);
  const { t } = useTranslation(messages);
  const { t: translate } = useTranslation(feedback);
  const anchor = useRef<View>(null);
  const [fallback, setFallback] = useState<PredictionEvent>();
  const visible = live && idle && event.type !== "clear" && draft === "";
  const displayed = useRef<PredictionEvent | null>(null);
  const inline = live && idle && layout.platform === "web" && event.type === "suggest" && fallback !== event;
  function record(action: InteractionAction, rank = index) {
    if (event.type !== "suggest") return;
    void client.rpc(interaction, { agentId, turnId: event.turnId, subscriptionId: event.subscriptionId, action, index: rank })
      .catch(() => console.warn("prediction.metric_failed"));
  }
  const checked = useRef<PredictionEvent>(undefined);
  useLayoutEffect(() => {
    record("received");
  }, [event]);
  useLayoutEffect(() => {
    // Connecting is a normal subscription transition. Wait for a live subscription.
    if (!live || event.type !== "suggest" || checked.current === event) return;
    checked.current = event;
    if (!idle || draft !== "") record(!idle ? "blocked_busy" : "blocked_draft");
  }, [event, live, idle, draft]);
  const androidPreview = visible && layout.platform === "android" && event.type === "suggest" && fallback !== event;
  useLayoutEffect(() => {
    if (!androidPreview) return;
    const restore = previewAndroidPrompt(anchor.current, text);
    if (!restore) setFallback(event);
    else record("shown");
    return restore;
  }, [androidPreview, event, text, agentId]);
  const pending = visible && event.type === "pending";
  const caption = values.caption === "hidden" ? "" : translate(values.caption) + "…";
  const webPending = pending && layout.platform === "web";
  useLayoutEffect(() => {
    if (webPending) return showPending(anchor.current, values.effect, caption);
  }, [webPending, values.effect, caption, agentId]);
  const webSuggest = visible && event.type === "suggest" && layout.platform === "web";
  useLayoutEffect(() => {
    if (webSuggest) return showSuggestion(anchor.current);
  }, [webSuggest, event, agentId]);
  const footerVisible = visible && !inline && !androidPreview && event.type === "suggest";
  useLayoutEffect(() => {
    if (footerVisible) record("shown");
  }, [footerVisible, event]);
  function cycle() {
    if (event.type !== "suggest") return;
    record("cycled");
    const count = event.choices.length;
    setPosition({ turnId: event.turnId, index: (index + 1) % count });
  }
  function dismiss(rank = index) {
    record("dismissed", rank);
    setEvent({ type: "clear" });
  }

  function accept(rank = index, expected = "") {
    if (event.type === "error") {
      dismiss();
      client.openSettings("prediction");
      return false;
    }
    const [target] = client.composers({ agentId });
    if (!live || !idle || event.type !== "suggest" || target?.prompt !== expected) return false;
    target.setPrompt(event.choices[rank]);
    record("accepted", rank);
    void target.focus().catch(() => console.warn("prediction.focus_failed"));
    return true;
  }

  // Native clients expose the draft after the keyboard commits a space.
  useLayoutEffect(() => {
    if (!nativeSpace) {
      displayed.current = visible && event.type === "suggest" ? event : null;
      return;
    }
    if (live && idle && event.type === "suggest" && displayed.current === event) {
      const [target] = client.composers({ agentId });
      if (target?.prompt === " ") {
        target.setPrompt(text);
        record("accepted");
      }
    }
    displayed.current = null;
  }, [nativeSpace, visible, live, idle, event, client, agentId]);

  const ghost = useRef<ReturnType<typeof mountGhost>>(undefined);
  useLayoutEffect(() => {
    if (!inline || event.type !== "suggest") return;
    const overlay = mountGhost(anchor.current, event.choices, {
      accept, dismiss, index, shown: () => record("shown"),
      cycle: rank => record("cycled", rank),
      colors: theme.colors,
      all: t("all"),
      hint: t("hint"),
    });
    if (!overlay) return setFallback(event);
    ghost.current = overlay;
    return () => {
      ghost.current = undefined;
      overlay.remove();
    };
  }, [inline, event, index, agentId, client, theme, t]);
  useLayoutEffect(() => {
    ghost.current?.sync();
  }, [draft]);

  const controls = <>
    {!!counter && <Pressable accessibilityRole="button" onPress={cycle} style={{ padding: 12 }}>
      <Text style={{ color: theme.colors.foreground }}>{counter}</Text>
    </Pressable>}
    <Pressable accessibilityRole="button" accessibilityLabel={t("dismiss")} onPress={() => dismiss()} style={{ padding: 14 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 18 }}>×</Text>
    </Pressable>
  </>;
  return <>
    {androidPreview && <View ref={anchor} collapsable={false} style={{ flexDirection: "row", justifyContent: "flex-end", alignItems: "center" }}>
      <Pressable accessibilityRole="button" onPress={() => accept()} style={{ padding: 12 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>{t("draft")}</Text>
      </Pressable>
      {controls}
    </View>}
    {subscribed && <Watch agentId={agentId} onEvent={setEvent} onLive={setLive} />}
    {layout.platform === "web" && <View ref={anchor} style={{ height: webPending && values.effect === "toolbar" ? 36 : 0 }} />}
    {pending && !webPending && caption &&
      <Text style={{ color: theme.colors.foregroundMuted, padding: 8 }}>
        {caption}
      </Text>}
    {visible && !inline && !androidPreview && event.type !== "pending" && <View style={{ flexDirection: "row", alignItems: "center", borderRadius: 12,
      backgroundColor: theme.colors.surface1, marginVertical: 8 }}>
      <Pressable accessibilityRole="button" onPress={() => accept()} style={{ flex: 1, padding: 12 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 12, opacity: 0.65 }}>
          {event.type === "suggest" ? (layout.platform === "web" ? t("draft") : "Space") : t("settings")}
        </Text>
        <Text style={{ color: theme.colors.foreground, marginTop: 4 }}>
          {event.type === "suggest" ? text : t(event.reason)}
        </Text>
      </Pressable>
      {controls}
    </View>}
  </>;
}

function Watch({ agentId, onEvent, onLive }: {
  agentId: string;
  onEvent: (event: PredictionEvent) => void;
  onLive: (live: boolean) => void;
}) {
  const subscription = useSubscription(predictions, { agentId }, onEvent);
  useLayoutEffect(() => {
    onLive(subscription.status === "live");
    if (subscription.status !== "live") onEvent({ type: "clear" });
    return () => onLive(false);
  }, [subscription.status, onLive, onEvent]);
  return null;
}
