import { useFocusEffect } from "@react-navigation/native";
import { RECOMMENDED_THEMES } from "@t3tools/shared/recommendedThemes";
import { useCallback, useState } from "react";
import { Linking, Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../../../components/AppText";
import { cn } from "../../../../lib/cn";
import type { RecommendedMobileTheme } from "../../../../lib/recommendedMobileThemes";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";

type Credits = typeof import("@t3tools/shared/recommendedThemes/credits.json");

function ThemeCredit({ theme }: { readonly theme: RecommendedMobileTheme }) {
  const [notice, setNotice] = useState<Credits[keyof Credits] | null>(null);
  const [failed, setFailed] = useState(false);
  const toggle = async () => {
    if (notice) return setNotice(null);
    try {
      const credits = await import("@t3tools/shared/recommendedThemes/credits.json");
      setNotice(credits.default[theme.slug]);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  return (
    <View className="gap-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: !!notice }}
        onPress={toggle}
        className="min-h-11 justify-center"
      >
        <Text className="font-t3-medium text-primary-text">
          {notice ? "Hide source and MIT license" : "Source and MIT license"}
        </Text>
      </Pressable>
      {failed ? <Text>Could not open the license. Try again.</Text> : null}
      {notice ? (
        <View className="gap-2">
          <Text selectable>Original name · {notice.originalName}</Text>
          <Text selectable>Author · {notice.author}</Text>
          <Text
            accessibilityRole="link"
            selectable
            className="text-primary-text"
            onPress={() => void Linking.openURL(notice.sourceUrl).catch(() => undefined)}
          >
            {notice.sourceUrl}
          </Text>
          {"backgroundUrl" in notice ? (
            <Text selectable>Wallpaper (web and desktop) · {notice.backgroundUrl}</Text>
          ) : null}
          <Text selectable className="text-sm">
            {notice.licenseText}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function PaletteSample({ theme }: { readonly theme: RecommendedMobileTheme }) {
  const stroke = theme.appearance === "light" ? "#00000040" : "#ffffff50";
  return (
    <View
      className="h-20 flex-row overflow-hidden rounded-xl border border-border"
      style={{ backgroundColor: theme.canvas }}
    >
      <View className="w-12 gap-1.5 p-2" style={{ backgroundColor: theme.accent + "20" }}>
        <View className="h-1 rounded-full" style={{ backgroundColor: theme.accent }} />
        <View className="h-1 w-5 rounded-full" style={{ backgroundColor: stroke }} />
        <View className="h-1 rounded-full" style={{ backgroundColor: stroke }} />
      </View>
      <View className="flex-1 justify-between p-2">
        <View
          className="h-3 w-14 self-end rounded-full"
          style={{ backgroundColor: theme.accent }}
        />
        <View className="gap-1">
          <View className="h-1 w-4/5 rounded-full" style={{ backgroundColor: stroke }} />
          <View className="h-1 w-2/5 rounded-full" style={{ backgroundColor: stroke }} />
        </View>
        <View
          className="h-4 justify-center rounded-full border px-1"
          style={{ borderColor: stroke }}
        >
          <View
            className="size-2 self-end rounded-full"
            style={{ backgroundColor: theme.accent }}
          />
        </View>
      </View>
    </View>
  );
}

export function RecommendedThemeSection() {
  const { isReady, recommendedThemes, themePreview, setThemePreview, setRecommendedTheme } =
    useAppearancePreferences();
  useFocusEffect(useCallback(() => () => setThemePreview(null), [setThemePreview]));

  return (
    <View className="gap-3">
      <View className="gap-1 px-2">
        <Text className="font-t3-medium">Recommended</Text>
        <Text className="text-sm text-foreground-muted">
          Tap a theme to try its colors. Mobile keeps your light and dark modes separate.
        </Text>
      </View>
      {(["light", "dark"] as const).map((appearance) => {
        const label = appearance === "light" ? "Light" : "Dark";
        const selected = recommendedThemes[appearance];
        const preview = themePreview?.appearance === appearance ? themePreview : null;
        return (
          <View key={appearance} className="gap-2">
            <View className="flex-row items-center justify-between gap-3 px-2">
              <Text className="text-sm font-t3-medium text-foreground-muted">{label}</Text>
              {selected ? (
                <Pressable
                  accessibilityRole="button"
                  className="min-h-11 shrink justify-center"
                  onPress={() => setRecommendedTheme(selected, false)}
                >
                  <Text className="text-sm font-t3-medium text-primary-text">
                    Remove {selected.name}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerClassName="gap-3"
            >
              {RECOMMENDED_THEMES.filter((theme) => theme.appearance === appearance).map(
                (theme) => (
                  <Pressable
                    key={theme.id}
                    accessibilityLabel={`Try ${theme.name}, ${label}, by ${theme.author}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected: selected === theme, disabled: !isReady }}
                    disabled={!isReady}
                    className={cn(
                      "w-52 gap-1 rounded-2xl border bg-grouped-card p-3 active:bg-subtle",
                      (preview ?? selected) === theme ? "border-primary" : "border-border",
                    )}
                    onPress={() => setThemePreview(theme)}
                  >
                    <PaletteSample theme={theme} />
                    <Text className="mt-1 font-t3-medium">{theme.name}</Text>
                    <Text className="text-sm text-foreground-muted">{theme.author}</Text>
                  </Pressable>
                ),
              )}
            </ScrollView>
            {preview ? (
              <View className="gap-2 rounded-2xl border border-border bg-grouped-card px-4 pt-4 pb-1">
                <Text accessibilityLiveRegion="polite" className="font-t3-medium">
                  {preview.name} · {label}
                </Text>
                <View className="flex-row flex-wrap gap-3">
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-11 grow items-center justify-center rounded-full bg-subtle px-3"
                    onPress={() => setThemePreview(null)}
                  >
                    <Text className="font-t3-medium">Cancel</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    className="min-h-11 grow items-center justify-center rounded-full bg-primary px-3"
                    onPress={() => setRecommendedTheme(preview, selected !== preview)}
                  >
                    <Text className="font-t3-medium text-primary-foreground">
                      {selected === preview ? "Remove" : `Apply to ${label}`}
                    </Text>
                  </Pressable>
                </View>
                <ThemeCredit key={preview.id} theme={preview} />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}
