import {useCallback, useRef, useState} from "react";
import {AccessibilityInfo, ActivityIndicator, findNodeHandle, FlatList, Modal, Pressable, ScrollView, Text, View} from "react-native";
import {SafeAreaView} from "react-native-safe-area-context";
import {useFocusEffect} from "expo-router";
import {useAuth} from "@/context/authContext";
import {useColorTheme} from "@/context/colorThemeContext";
import {workoutTemplateService as service, WorkoutTemplateConflictError, WorkoutTemplateStoredDataError} from "@/services/workoutTemplateService";
import {subscribeTemplateLibraryChanges} from "@/services/workoutTemplateLibraryChanges";
import type {WorkoutTemplate} from "@/types/interfaces/workoutTemplatePersistence";
import {TemplatePreview, templateSummary} from "./TemplatePreview";
import {TemplateEditor} from "./TemplateEditor";

export default function TemplateLibrary() {
  const {user, sessionKey} = useAuth();
  // Clear rows, dialogs and callbacks synchronously across account/session changes.
  return user ? <AccountTemplateLibrary key={`${user.id}:${sessionKey}`} ownerId={user.id} /> : null;
}

function AccountTemplateLibrary({ownerId}: {ownerId: string}) {
  const {theme} = useColorTheme();
  const [listing, setListing] = useState<Awaited<ReturnType<typeof service.listForLibrary>> | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [dialog, setDialog] = useState<{kind: "preview" | "delete"; template: WorkoutTemplate} | null>(null);
  const [editing, setEditing] = useState<WorkoutTemplate | "create" | null>(null);
  const editorClose = useRef<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const active = useRef(false), epoch = useRef(0), request = useRef(0), mutation = useRef(false);
  const heading = useRef<Text>(null);
  const text = {color: theme.color.textPrimary, fontFamily: theme.fonts.body, fontSize: 16, lineHeight: 24};

  const refresh = useCallback(async (keepPreview = false) => {
    const scope = epoch.current, ticket = ++request.current;
    setLoading(true); setLoadError(null);
    try {
      const result = await service.listForLibrary(ownerId);
      if (active.current && scope === epoch.current && ticket === request.current) setListing(result);
    } catch {
      if (active.current && scope === epoch.current && ticket === request.current) {
        setListing(null);
        if (!keepPreview) setDialog(null);
        setLoadError("Could not load your templates. Please try again.");
      }
    } finally {
      if (active.current && scope === epoch.current && ticket === request.current) setLoading(false);
    }
  }, [ownerId]);

  useFocusEffect(useCallback(() => {
    active.current = true; epoch.current++; setDialog(null); setBusy(mutation.current);
    void refresh();
    const unsubscribe = subscribeTemplateLibraryChanges(ownerId, () => { if (active.current) void refresh(true); });
    return () => { unsubscribe(); active.current = false; epoch.current++; request.current++; };
  }, [ownerId, refresh]));

  const mutate = async (kind: "duplicate" | "delete", template: WorkoutTemplate) => {
    if (!active.current || mutation.current || template.userId !== ownerId) return;
    mutation.current = true; setBusy(true); setNotice(null);
    const scope = epoch.current;
    const current = () => active.current && scope === epoch.current;
    // Invalidate any read begun before this mutation.
    request.current++;
    try {
      if (kind === "duplicate") await service.duplicate(ownerId, template.id, template.revision);
      else await service.delete(ownerId, template.id, template.revision);
      if (current()) {
        setDialog(null);
        setNotice(kind === "duplicate" ? "Template duplicated." : "Template deleted.");
        await refresh();
      }
    } catch (error) {
      if (current()) {
        setDialog(null);
        setNotice(error instanceof WorkoutTemplateConflictError
          ? "This template changed. The library has been refreshed. Review it before trying again."
          : error instanceof WorkoutTemplateStoredDataError
            ? "This template is unsupported or damaged. Its saved data has been preserved."
            : "The operation could not be confirmed. Refresh and check the library before trying again.");
        await refresh();
      }
    } finally {
      mutation.current = false;
      // Busy is local mount state; clear even if the tab blurred while saving.
      if (active.current) setBusy(false);
      if (active.current && scope !== epoch.current) { setDialog(null); void refresh(); }
    }
  };

  const button = (label: string, onPress: () => void, danger = false, disabled = busy) => <Pressable
    accessibilityRole="button" accessibilityLabel={label} accessibilityState={{disabled}} disabled={disabled}
    onPress={() => { if (!disabled) onPress(); }}
    style={({pressed}) => ({minHeight: theme.spacing.buttonHeight, padding: theme.spacing.md, borderWidth: 1,
      borderColor: theme.color.border, borderRadius: 8, justifyContent: "center", opacity: disabled ? 0.5 : pressed ? 0.7 : 1,
      backgroundColor: theme.color.surface2})}>
    <Text style={[text, {color: danger ? theme.color.textDanger : theme.color.textPrimary, textAlign: "center"}]}>{label}</Text>
  </Pressable>;
  const dismiss = () => { if (!mutation.current) setDialog(null); };
  const closeEditor = (conflict: boolean) => {
    setEditing(null);
    if (conflict) { setDialog(null); void refresh(); }
  };
  const showUpdatedTemplate = (template: WorkoutTemplate) => {
    setEditing(null);
    setDialog({kind: "preview", template});
    setNotice("Template updated.");
    setListing(previous => previous && ({...previous, templates: previous.templates.map(row => row.id === template.id ? template : row)}));
    void refresh(true);
  };
  const showCreatedTemplate = () => {
    setEditing(null);
    setNotice("Template created.");
    void refresh();
  };

  return <View style={{flex: 1, backgroundColor: theme.color.background}}>
    <FlatList data={listing?.templates ?? []} keyExtractor={item => item.id} contentContainerStyle={{padding: theme.spacing.lg, gap: theme.spacing.md, flexGrow: 1}}
      ListHeaderComponent={<View style={{gap: theme.spacing.md}}>
        <Text style={text}>Reusable starting points for your workouts.</Text>
        {button("Create Template", () => { setNotice(null); setEditing("create"); })}
        {button("Refresh templates", () => { setDialog(null); void refresh(); }, false, busy || loading)}
        {loading && <ActivityIndicator accessibilityLabel="Loading templates" color={theme.color.accent} />}
        {notice && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>{notice}</Text>}
        {loadError && <Text accessibilityRole="alert" style={text}>{loadError}</Text>}
        {listing?.hasUnavailableTemplates && <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={text}>
          Some saved templates could not be loaded. Their saved data has been preserved.
        </Text>}
      </View>}
      ListEmptyComponent={!loading && !loadError && !listing?.hasUnavailableTemplates ? <Text style={[text, {paddingVertical: theme.spacing.xl}]}>No templates yet. Your saved templates will appear here.</Text> : null}
      renderItem={({item}) => <View style={{backgroundColor: theme.color.surface, padding: theme.spacing.lg, borderRadius: 12, gap: theme.spacing.sm, borderWidth: 1, borderColor: theme.color.border}}>
        <Text accessibilityRole="header" style={[text, {fontFamily: theme.fonts.heading, fontSize: 20}]}>{item.name}</Text>
        <Text style={text}>{item.workoutType.charAt(0).toUpperCase() + item.workoutType.slice(1)}</Text>
        <Text style={text}>{templateSummary(item)}</Text>
        {button(`Preview ${item.name}`, () => setDialog({kind: "preview", template: item}))}
        {button(`Duplicate ${item.name}`, () => { void mutate("duplicate", item); })}
        {button(`Delete ${item.name}`, () => setDialog({kind: "delete", template: item}), true)}
      </View>} />
    {(editing || dialog) && <Modal transparent animationType="fade" visible presentationStyle="overFullScreen"
      onRequestClose={() => { if (editing) editorClose.current?.(); else dismiss(); }}
      onShow={() => { const target = findNodeHandle(heading.current); if (target != null) AccessibilityInfo.setAccessibilityFocus(target); }}>
      {editing ? <TemplateEditor ownerId={ownerId} template={editing === "create" ? undefined : editing}
        closeRequest={editorClose} onCancel={closeEditor} onSaved={editing === "create" ? showCreatedTemplate : showUpdatedTemplate} /> : dialog &&
      <SafeAreaView edges={["top", "bottom", "left", "right"]} style={{flex: 1, padding: theme.spacing.lg, justifyContent: "center", alignItems: "center", backgroundColor: "rgba(0,0,0,0.6)"}}>
        <View accessibilityViewIsModal onAccessibilityEscape={dismiss} style={{width: "100%", maxWidth: 560, maxHeight: "100%", flexShrink: 1, padding: theme.spacing.lg, borderRadius: 16, backgroundColor: theme.color.surface, gap: theme.spacing.md}}>
          <Text ref={heading} accessibilityRole="header" style={[text, {fontFamily: theme.fonts.heading, fontSize: 22}]}>{dialog.kind === "preview" ? dialog.template.name : "Delete template?"}</Text>
          <ScrollView style={{flexGrow: 0, flexShrink: 1}} contentContainerStyle={{gap: theme.spacing.lg}}>
            {dialog.kind === "preview" ? <TemplatePreview template={dialog.template} /> : <>
              <Text style={text}>Delete “{dialog.template.name}” from your library? Workouts and other copies will keep their contents.</Text>
              {button("Confirm delete template", () => { void mutate("delete", dialog.template); }, true)}
            </>}
          </ScrollView>
          {dialog.kind === "preview" && button("Edit Template", () => { setNotice(null); setEditing(dialog.template); })}
          {button(dialog.kind === "preview" ? "Close preview" : "Cancel", dismiss)}
          {busy && <ActivityIndicator accessibilityLabel="Updating templates" color={theme.color.accent} />}
        </View>
      </SafeAreaView>}
    </Modal>}
  </View>;
}
