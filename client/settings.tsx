import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import {
  defineTranslations, usePaseo, useSettings, useTranslation, type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import {
  FlatList, Icon, Modal, ProviderIcon, SettingsAction, SettingsCard, SettingsRow,
  SettingsSection, SettingsSelect, SettingsSwitch, TextInput,
} from "@getpaseo/plugin/client/ui";
import { feedback } from "./messages";
import { mountEffect } from "./feedback";
import { captions, effects, maxCandidates, preferences, type Preferences } from "../shared/settings";

import type { PaseoProviderSnapshotResult } from "@getpaseo/client";

type Entry = PaseoProviderSnapshotResult["entries"][number];
const messages = defineTranslations({
  resources: {
    en: {
      candidateCount: "Maximum suggestions",
      enabled: "Predict next prompt", hint: "Send recent dialogue, the initial request and selected tool results to the prediction provider.",
      title: "Agent and model", follow: "Follow current agent", auto: "Automatic", effort: "Reasoning effort",
      older: "Older models", more: "All models",
      search: "Search agents and models…", empty: "No matching models", loading: "Loading models…",
      unavailable: "Model catalog unavailable", retry: "Retry", reset: "Reset", current: "Current model",
    },
    "zh-CN": {
      candidateCount: "候选数量上限",
      enabled: "预测下一条提示词", hint: "每轮结束后，将原始需求、近期对话和部分工具结果发送给预测模型。",
      title: "Agent 和模型", follow: "跟随当前 Agent", auto: "自动", effort: "思考等级",
      older: "旧版模型", more: "全部模型",
      search: "搜索 Agent 和模型…", empty: "没有匹配的模型", loading: "正在加载模型…",
      unavailable: "模型列表不可用", retry: "重试", reset: "重置", current: "当前模型",
    },
  },
});

function useCatalog() {
  const paseo = usePaseo();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let live = true;
    setFailed(false);
    async function load() {
      const snapshot = await paseo.providers.snapshot();
      if (!live) return;
      setEntries(snapshot.entries);
      if (snapshot.entries.some(entry => entry.status === "loading")) {
        const ready = await paseo.providers.waitForReady({ timeoutMs: 12000 });
        if (live) setEntries(ready.entries);
      }
    }
    void load().catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [paseo, revision]);
  return { entries, failed, retry: () => setRevision(value => value + 1) };
}

function Preview({ values, theme, web }: { values: Preferences; theme: PluginSurfaceProps["theme"]; web: boolean }) {
  const { t } = useTranslation(feedback);
  const target = useRef<View>(null);
  const caption = values.caption === "hidden" ? "" : t(values.caption) + "…";
  useLayoutEffect(() => {
    if (web) return mountEffect(target.current, values.effect, caption);
  }, [web, values.effect, caption]);
  return <View style={{ padding: 16, gap: 10 }}>
    <Text style={{ color: theme.colors.foregroundMuted }}>{t("preview")}</Text>
    <View ref={target} style={{ borderRadius: 16, borderWidth: 1, borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1, minHeight: 88, padding: 14 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 16 }}>
        {values.effect === "toolbar" && web ? t("placeholder") : caption || t("placeholder")}
      </Text>
    </View>
  </View>;
}

export function Settings({ theme, layout, host }: PluginSurfaceProps) {
  const { t } = useTranslation(messages);
  const { t: translate } = useTranslation(feedback);
  const { colors } = theme;
  const settings = useSettings(preferences);
  const { entries, failed, retry } = useCatalog();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<boolean>();
  const [browse, setBrowse] = useState("");

  if (settings.status === "loading") return null;
  if (settings.status !== "ready") {
    return <SettingsAction label={t("title")} error={settings.error} actionLabel={t("reset")}
      onPress={() => void settings.reset()} />;
  }
  const { values, revision, saving, save, saveError } = settings;
  const { provider, model } = values;
  const visible = entries.filter(entry => entry.provider === provider ||
    (entry.enabled && entry.status !== "unavailable"));
  const working = visible.filter(entry => entry.status === "ready" || entry.status === "loading");
  const errors = visible.filter(entry => entry.status === "error" || entry.status === "unavailable");
  const providers = [...working, ...errors].map(entry => entry.provider);
  const names = Object.fromEntries(entries.map(entry => [entry.provider, entry.label || entry.provider]));
  const catalog = new Map(visible.map(entry => [entry.provider,
    entry.status === "loading" ? undefined : entry.status === "ready"
      ? entry.models?.filter(item => item.isSelectable !== false) ?? [] : null]));
  const selected = catalog.get(provider)?.find(item => item.id === model);
  const follow = { label: t("follow"), value: "" };
  const active = providers.includes(browse) ? browse : providers.find(id => catalog.get(id)?.length) ?? providers[0] ?? "";
  const models = catalog.get(active) ?? [];
  const byId = new Map(models.map(item => [item.id, item]));
  const shown = visible.find(entry => entry.provider === active)?.shownModels ?? [];
  const picked = shown.flatMap(id => byId.get(id) ?? []);
  const primary = picked.length ? picked : models.filter(item => !item.legacy);
  const folded = primary.length ? models.filter(item => !primary.includes(item)) : [];
  const showAll = expanded ?? (provider === active && folded.some(item => item.id === model));
  const search = query.toLowerCase().trim();
  const words = search.split(/\s+/);
  const rows = search ? providers.flatMap(id => (catalog.get(id) ?? []).flatMap(item => {
    const title = item.label.toLowerCase();
    const text = [id, names[id], title, item.id, item.description, ...(item.aliases ?? [])].join(" ").toLowerCase();
    if (!words.every(word => text.includes(word))) return [];
    const rank = title === search || item.id.toLowerCase() === search ? 0 : title.startsWith(search) ? 1 : 2;
    return [{ ...item, rank }];
  })).sort((a, b) => a.rank - b.rank) : primary.length ? [...primary, ...(showAll ? folded : [])] : models;
  const efforts = selected?.thinkingOptions ?? (model ? [] : Array.from(new Map(visible.filter(entry => entry.status === "ready").flatMap(entry =>
    entry.models?.filter(item => item.isSelectable !== false).flatMap(item => item.thinkingOptions ?? []) ?? []).map(option => [option.id, option])).values()));
  function update(patch: Partial<Preferences>) {
    return save({ ...values, ...patch }, revision);
  }
  async function choose(next: Preferences["provider"], nextModel: string) {
    if (next === provider && nextModel === model) {
      setOpen(false);
      return;
    }
    if (await update({ provider: next, model: nextModel, effort: "" })) setOpen(false);
  }
  const row = { flexDirection: "row", alignItems: "center", gap: 8 } as const;
  const muted = colors.foregroundMuted;
  const label = { color: colors.foreground, fontSize: 14 };
  const unavailable = failed || catalog.get(active) === null || !active;
  return (
    <SettingsSection title="Next Prompt">
      <SettingsCard>
        <SettingsSwitch label={t("enabled")} value={values.enabled} disabled={saving}
          hint={t("hint")} onValueChange={enabled => void update({ enabled })} />
        <SettingsSelect label={t("candidateCount")} value={String(values.candidateCount)} disabled={saving}
          options={Array.from({ length: maxCandidates }, (_, index) => {
            const value = String(index + 1);
            return { label: value, value };
          })}
          onValueChange={value => void update({ candidateCount: Number(value) })} />
        <SettingsRow label={t("title")} error={provider && model && entries.length > 0 && !selected
          ? t("unavailable") : null}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("title")} disabled={saving}
            style={{ ...row, maxWidth: layout.compact ? 180 : 320, paddingVertical: 8 }}
            onPress={() => {
              setBrowse(provider);
              setExpanded(undefined);
              retry();
              setQuery("");
              setOpen(true);
            }}>
            {provider && <ProviderIcon provider={provider} hostId={host.id} size={16} color={muted} />}
            <Text numberOfLines={1} style={{ ...label, flexShrink: 1 }}>
              {provider ? selected?.label || model || t("current") : follow.label}
            </Text>
            <Icon name="ChevronDown" size={15} color={muted} />
          </Pressable>
        </SettingsRow>
        <SettingsSelect label={t("effort")} value={values.effort} disabled={saving || (!!model && !selected)}
          options={[model ? { label: t("auto"), value: "" } : follow, ...efforts.map(item => ({ label: item.label, value: item.id }))]}
          onValueChange={effort => void update({ effort })} />
        {layout.platform === "web" && <SettingsSelect label={translate("effect")} disabled={saving}
          value={values.effect} options={effects.map(value => ({ value, label: translate(value) }))}
          onValueChange={effect => void update({ effect: effect as Preferences["effect"] })} />}
        <SettingsSelect label={translate("caption")} disabled={saving} value={values.caption}
          options={captions.map(value => ({ value, label: translate(value) }))}
          onValueChange={caption => void update({ caption: caption as Preferences["caption"] })} />
        <Preview values={values} theme={theme} web={layout.platform === "web"} />
        {saveError && <SettingsAction label={t("title")} error={saveError} actionLabel={t("retry")}
          onPress={() => void settings.reload()} />}
      </SettingsCard>
      <Modal open={open} title={t("title")} onOpenChange={setOpen}>
        <Modal.Content scrollable={false} contentContainerStyle={{ padding: 0, gap: 0 }}>
          <View style={{ ...row, borderBottomWidth: 1, borderColor: colors.border, paddingHorizontal: 16 }}>
            <Icon name="Search" color={muted} size={17} />
            <TextInput autoFocus={!layout.compact} placeholder={t("search")} placeholderTextColor={muted}
              value={query} onChangeText={setQuery} autoCapitalize="none" autoCorrect={false}
              style={{ ...label, flex: 1, height: 50 }} />
          </View>
          <Pressable disabled={saving} onPress={() => void choose("", "")}
            style={{ ...row, padding: 14, borderBottomWidth: 1, borderColor: colors.border }}>
            <Icon name="Layers" color={muted} size={16} />
            <Text style={{ ...label, flex: 1 }}>{follow.label}</Text>
            {!provider && <Icon name="Check" size={16} color={muted} />}
          </Pressable>
          {saveError && <Text style={{ color: colors.statusDanger, padding: 8 }}>{saveError}</Text>}
          <View style={{ flex: 1, minHeight: 0, flexDirection: layout.compact ? "column" : "row" }}>
            {!search && providers.length > 1 && <ScrollView horizontal={layout.compact} style={{ flexGrow: 0, maxWidth: layout.compact ? "100%" : "42%", borderColor: colors.border,
              borderRightWidth: layout.compact ? 0 : 1, borderBottomWidth: layout.compact ? 1 : 0 }}>
              {providers.map(id => (
                <Pressable key={id} accessibilityRole="button" accessibilityState={{ selected: active === id }}
                  onPress={() => {
                    setBrowse(id);
                    setExpanded(undefined);
                  }}
                  style={({ pressed }) => ({ ...row, paddingHorizontal: 14, paddingVertical: 10,
                    borderTopWidth: !layout.compact && working.length && id === errors[0]?.provider ? 1 : 0,
                    borderColor: colors.border, opacity: catalog.get(id) === null ? 0.6 : 1,
                    backgroundColor: active === id || pressed ? colors.surface2 : undefined })}>
                  <ProviderIcon provider={id} hostId={host.id} size={17} color={muted} />
                  <Text style={label}>{names[id]}</Text>
                  {catalog.get(id) === null && <Icon name="AlertTriangle" color={muted} size={14} />}
                </Pressable>
              ))}
            </ScrollView>}
            <FlatList key={search ? "search" : active} style={{ flex: 1 }} data={rows}
              ListHeaderComponent={!search && active ? <Text style={{ ...label, fontWeight: "600", padding: 12 }}>
                {names[active]}
              </Text> : null}
              ListFooterComponent={!search && folded.length ? <Pressable accessibilityRole="button"
                accessibilityState={{ expanded: showAll }} style={{ ...row, padding: 12 }}
                onPress={() => setExpanded(!showAll)}>
                <Icon name={showAll ? "ChevronUp" : "ChevronDown"} color={muted} size={16} />
                <Text style={{ color: muted }}>{picked.length ? t("more") : t("older")}</Text>
              </Pressable> : null}
              keyboardShouldPersistTaps="handled" keyExtractor={item => item.provider + "/" + item.id}
              ListEmptyComponent={<View style={{ padding: 16, gap: 12 }}>
                <Text style={{ color: muted }}>{search && working.length ? t("empty") : unavailable ? t("unavailable")
                  : catalog.get(active) ? t("empty") : t("loading")}</Text>
                {unavailable && <Pressable onPress={retry}><Text style={label}>{t("retry")}</Text></Pressable>}
              </View>}
              renderItem={({ item }) => {
                const checked = provider === item.provider && item.id === model;
                return (
                  <Pressable accessibilityRole="button" accessibilityState={{ selected: checked }}
                    disabled={saving} onPress={() => void choose(item.provider, item.id)}
                    style={({ pressed }) => ({ ...row, padding: 12,
                      backgroundColor: checked || pressed ? colors.surface2 : undefined })}>
                    <ProviderIcon provider={item.provider} hostId={host.id} size={16} color={muted} />
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text style={label}>{item.label || item.id}</Text>
                      <Text style={{ color: muted, fontSize: 12 }} numberOfLines={1}>
                        {search ? names[item.provider] + " · " + item.id : item.description || item.id}
                      </Text>
                    </View>
                    {checked && <Icon name="Check" size={16} color={muted} />}
                  </Pressable>
                );
              }} />
          </View>
        </Modal.Content>
      </Modal>
    </SettingsSection>
  );
}
