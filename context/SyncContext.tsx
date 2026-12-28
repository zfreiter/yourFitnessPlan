import type { MaxStatus } from "@/services/trainingMaxSync";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import { Text } from "react-native";
import { supabase } from "@/lib/supabaseClient";
import { syncService, type CoordinatedTemplateUpload, type CoordinatedTemplateDownload } from "@/services/syncService";
import { isWorkoutTemplateUploadEnabled } from "@/services/workoutTemplateUploadFlag";
import { useAppInit } from "./AppInitContext";
import { useAuth } from "./authContext";
import { profileService } from "@/services/profileService";
import type { ProfileStatus } from "@/services/profileSync";
import type { PreferenceStatus } from "@/services/preferenceSync";

type TemplateOutcomes = {templateUpload?: CoordinatedTemplateUpload; templateDownload?: CoordinatedTemplateDownload};

interface SyncContextType extends TemplateOutcomes {
  isSyncLoading: boolean;
  isSyncing: boolean;
  isProfileSet: boolean;
  invalidateProfile: () => void;
  resetSync: () => Promise<void>;
  refreshWorkouts: () => Promise<{ success: boolean; error?: string } & TemplateOutcomes>;
  workoutRevision: number;
  preferenceRevision: number;
  profileRevision: number;
  maxRevision: number;
  maxStatus?: MaxStatus;

}

const SyncContext = createContext<SyncContextType>({
  isSyncLoading: true,
  isSyncing: true,
  isProfileSet: false,
  invalidateProfile: () => {},
  resetSync: async () => {},
  refreshWorkouts: async () => ({ success: false }),
  workoutRevision: 0,
  preferenceRevision: 0,
  profileRevision: 0,
  maxRevision: 0,
});

export function SyncProvider({ children }: { children: React.ReactNode }) {
  const [profileLoading, setProfileLoading] = useState(true);
  const [requestsByUser, setRequestsByUser] = useState<Record<string, number>>({});
  const activeUser = useRef<string | undefined>(undefined);
  const [profileUserId, setProfileUserId] = useState<string>();
  const [isSyncing, setIsSyncing] = useState(true);
  const [workoutRevision, setWorkoutRevision] = useState(0);
  const [profileRevision, setProfileRevision] = useState(0);
  const [profileOutcome, setProfileOutcome] = useState<{scope: string; status: ProfileStatus}>();
  const hydratedScope = useRef<string | undefined>(undefined);
  const [preferenceRevision, setPreferenceRevision] = useState(0);
  const [preferenceOutcome, setPreferenceOutcome] = useState<{scope: string; status: PreferenceStatus}>();
  const [error, setError] = useState<string | null>(null);
  const [templateOutcome, setTemplateOutcome] = useState<{scope: string; outcomes: TemplateOutcomes}>();
  const { isDbReady } = useAppInit();
  const { user, sessionKey, isCurrentSession } = useAuth();
  const isCurrent = useSessionLifetime();
  const scopeKey = `${sessionKey}:${user?.id ?? ""}`;
  activeUser.current = user?.id;
  const isProfileSet = !!user && profileUserId === scopeKey;
  const [maxRevision, setMaxRevision] = useState(0);
  const [maxOutcome, setMaxOutcome] = useState<{scope: string; status: MaxStatus}>();
  const maxStatus = maxOutcome?.scope === scopeKey ? maxOutcome.status : undefined;
  const publishMaxes = (status: MaxStatus) => {
    if (!isCurrent() || activeUser.current !== user?.id) return;
    setMaxOutcome({scope: scopeKey, status});
    if (status !== "failed") setMaxRevision(value => value + 1);
  };
  const profileStatus = profileOutcome?.scope === scopeKey ? profileOutcome.status : undefined;
  const publishProfile = (status: ProfileStatus) => {
    if (!isCurrent() || activeUser.current !== user?.id) return;
    setProfileOutcome({ scope: scopeKey, status });
    if (status !== "failed") setProfileRevision(value => value + 1);
  };
  const preferenceStatus = preferenceOutcome?.scope === scopeKey ? preferenceOutcome.status : undefined;
  const publishPreferences = (status: PreferenceStatus) => {
    if (!isCurrent() || activeUser.current !== user?.id) return;
    setPreferenceOutcome({ scope: scopeKey, status });
    if (status !== "failed") setPreferenceRevision(value => value + 1);
  };
  const requests = user ? requestsByUser[scopeKey] ?? 0 : 0;
  const isSyncLoading = profileLoading || requests > 0 || isSyncing;
  const changeRequests = (delta: number) => {
    if (!user) return;
    const key = scopeKey;
    setRequestsByUser(counts => {
      const next = { ...counts, [key]: (counts[key] ?? 0) + delta };
      if (next[key] <= 0) delete next[key];
      return next;
    });
  };
  const begin = () => changeRequests(1);
  const end = () => changeRequests(-1);

  useEffect(() => {
    setError(null);
    setIsSyncing(user ? syncService.isSyncActive(user.id) : false);
    return syncService.subscribeSyncActivity((userId, active) => {
      if (isCurrent() && activeUser.current === userId) setIsSyncing(active);
    });
  }, [user?.id, sessionKey]);

  // In SyncContext, accept an optional callback
  const refreshWorkouts = async (onComplete?: () => Promise<void>) => {
    if (!user || !isCurrent()) return { success: false, error: "Not signed in" };
    begin();
    const requestUser = user.id;
    const current = () => isCurrent() && activeUser.current === requestUser;
    let templates: TemplateOutcomes = {};
    let workoutPublished = false;
    const publishWorkout = (result: {success: boolean; error?: string}) => {
      if (!current() || workoutPublished) return;
      workoutPublished = true;
      if (result.success) setWorkoutRevision(revision => revision + 1);
      else setError(result.error ?? "");
    };
    try {
      setError(null);
      const combined = isWorkoutTemplateUploadEnabled()
        ? await syncService.refreshFromSettings(supabase, requestUser, current, publishWorkout, publishPreferences, publishProfile, publishMaxes)
        : {workout: await syncService.refreshWorkouts(supabase, requestUser, publishPreferences, publishProfile, publishMaxes)};
      if (!current()) return { success: false, error: "User changed" };
      if ("templateUpload" in combined && combined.templateUpload) {
        templates = {templateUpload: combined.templateUpload};
        if (combined.templateDownload) templates.templateDownload = combined.templateDownload;
        setTemplateOutcome({scope: scopeKey, outcomes: templates});
      }
      const result = combined.workout;
      if (!result.success) throw new Error(result.error);
      publishWorkout(result);
      await onComplete?.();
      return {success: true, ...templates};
    } catch (err) {
      const message = err instanceof Error ? err.message : "Refresh failed";
      if (isCurrent() && activeUser.current === requestUser) setError(message);
      return {success: false, error: message, ...templates};
    } finally {
      end();
    }
  };

  const initalizeProfile = async () => {
    setProfileUserId(undefined);
    setProfileLoading(true);
    if (!user) { setProfileLoading(false); return; }

    const requestUser = user.id;
    try {
      hydratedScope.current = undefined;
      const profile = await profileService.getProfile(requestUser, id => isCurrent() && isCurrentSession(id, sessionKey));

      if (!isCurrent() || activeUser.current !== requestUser) return;
      if (profile) {
        setProfileUserId(scopeKey);
      } else {
        console.log(
          "No profile found for user, getting profile from Supabase...",
        );
        const ready = await syncService.hydrateProfile(supabase, requestUser, publishProfile);
        if (!isCurrent() || activeUser.current !== requestUser) return;
        if (ready) {
          hydratedScope.current = scopeKey;
          setProfileUserId(scopeKey);
        } else {
          console.log("Profile hydration unavailable");
        }
      }
    } catch (err) {
      console.error("Profile initialization error:", err);
      if (isCurrent() && activeUser.current === requestUser) setError(
        err instanceof Error ? err.message : "Profile initialization error",
      );
    } finally {
      console.log(
        "Profile initialization complete, setting isProfileSet and isSyncLoading",
      );
      if (isCurrent() && activeUser.current === requestUser) setProfileLoading(false);
    }
  };

  const initializeSync = async (startup = false) => {
    if (!user || !isProfileSet || !isCurrent()) {
      console.log("Cannot initialize sync, user or profile not set");
      return;
    }

    const requestUser = user.id;
    const current = () => isCurrent() && activeUser.current === requestUser;
    let workoutPublished = false;
    const publishWorkout = (result: {success: true} | {success: false; error: unknown}) => {
      if (!current() || workoutPublished) return;
      workoutPublished = true;
      if (result.success) {
        setWorkoutRevision(revision => revision + 1);
        setError(null);
      } else setError(result.error instanceof Error ? result.error.message : "Sync error");
    };
    begin();

    try {

      const profile = startup && hydratedScope.current !== scopeKey ? publishProfile : undefined;
      if (startup && isWorkoutTemplateUploadEnabled()) {
        const {workout, templateUpload, templateDownload} = await syncService.syncOnStartup(supabase, requestUser, current, publishWorkout, publishPreferences, profile, publishMaxes);
        if (!current()) return;
        if (templateUpload || templateDownload) setTemplateOutcome({scope: scopeKey, outcomes: {templateUpload, templateDownload}});
        if (!workout.success) throw workout.error;
      } else await syncService.sync(supabase, requestUser, startup ? publishPreferences : undefined, profile, startup ? publishMaxes : undefined);
      publishWorkout({success: true});
    } catch (err) {
      console.error("Sync error:", err);
      if (isCurrent() && activeUser.current === requestUser) setError(err instanceof Error ? err.message : "Sync error");
    } finally {
      end();
    }
  };

  // Sync profile on app init if user is already signed in and db is ready (e.g. after app restart)
  useEffect(() => {
    if (!isDbReady) return;
    console.log("Initializing profile on app start...");
    initalizeProfile();
  }, [isDbReady, user?.id, sessionKey]);

  // Sync Workout data on app init if user is already signed in and db is ready (e.g. after app restart)
  useEffect(() => {
    if (!isDbReady || !user || !isProfileSet) return;
    console.log("Initializing sync on app start...");
    initializeSync(true);
  }, [isDbReady, user?.id, sessionKey, isProfileSet]);


  return (
    <SyncContext.Provider
      value={{
        isSyncLoading,
        isSyncing: isSyncing || requests > 0,
        isProfileSet,
        invalidateProfile: () => {
          if (isCurrent()) setProfileUserId(undefined);
        },
        resetSync: async () => {
          if (!isDbReady || !user || !isCurrent()) return;
          if (isProfileSet) return initializeSync();
          // The existing startup effect handles sync once the profile is ready.
          if (!profileLoading) await initalizeProfile();
        },
        refreshWorkouts,
        workoutRevision,
        preferenceRevision,
        profileRevision,
        maxRevision,
        maxStatus,
        ...(templateOutcome?.scope === scopeKey ? templateOutcome.outcomes : undefined),
      }}
    >
      {error && <Text accessibilityRole="alert" style={{ color: "red", textAlign: "center" }}>{error}</Text>}
      {profileStatus === "failed" && <Text accessibilityRole="alert">Profile sync failed. Local edits are preserved.</Text>}
      {profileStatus === "unresolved" && <Text accessibilityRole="alert">Older profile changes remain local and need review.</Text>}
      {preferenceStatus === "failed" && <Text accessibilityRole="alert">Preferences could not be synchronized. Local changes are preserved.</Text>}
      {preferenceStatus === "unresolved" && <Text accessibilityRole="alert">Some older preference changes remain local and need review.</Text>}
      {maxStatus === "failed" && <Text accessibilityRole="alert">Training max sync failed. Local history is preserved.</Text>}
      {maxStatus === "unresolved" && <Text accessibilityRole="alert">Some training max records remain unsynchronized.</Text>}
      {children}
    </SyncContext.Provider>
  );
}

export const useSync = () => {
  const context = useContext(SyncContext);

  if (!context) {
    throw new Error("useSync must be used within SyncProvider");
  }

  return context;
};
