import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import {
  createContext,
  useEffect,
  useState,
  useRef,
  ReactNode,
  useContext,
} from "react";
import {
  UserPreferences,
  UserPreferencesUpdate,
} from "@/types/interfaces/types";
import { useAuth } from "./authContext";
import { userPreferenceService } from "@/services/userPreferenceService";
import { useSync } from "./SyncContext";

export interface UserPreferenceType {
  isLoading: boolean;
  updateUserPreferences: (
    updatedPreferences: UserPreferencesUpdate,
  ) => Promise<"saved" | "failed" | "committed-unpublished">;
  userPreferences: UserPreferences | null;
}

export const UserPreferenceContext = createContext<
  UserPreferenceType | undefined
>(undefined);

export function useUserPreference(): UserPreferenceType {
  const value = useContext(UserPreferenceContext);
  if (process.env.NODE_ENV !== "production") {
    if (!value) {
      throw new Error("useAuth must be wrapped in a <AuthProvider />");
    }
  }
  return value!;
}

export const UserPreferenceProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [userPreferences, setUserPreferences] =
    useState<UserPreferences | null>(null);
  const { user, sessionKey, isLoading: isAuthLoading } = useAuth();
  const isCurrent = useSessionLifetime();

  const { isProfileSet, preferenceRevision } = useSync();
  const owner = user?.id;
  const revision = useRef(0);

  const updateUserPreferences: UserPreferenceType["updateUserPreferences"] = async input => {
    if (!owner || !isProfileSet || !isCurrent() || input.user_id !== owner) return "failed";
    let saved: UserPreferences;
    try {
      saved = await userPreferenceService.updateUserPreferences(owner, input, isCurrent);
    } catch (error) {
      console.warn("Preference save failed", error);
      return "failed";
    }
    if (!isCurrent() || saved.user_id !== owner) return "committed-unpublished";
    revision.current++;
    try {
      setUserPreferences(saved);
      return "saved";
    } catch (error) {
      console.warn("Saved preferences could not be published", error);
      return "committed-unpublished";
    }
  };

  useEffect(() => {
    if (isAuthLoading || !owner || !isProfileSet) {
      setUserPreferences(null);
      setIsLoading(false);
      return;
    }
    let active = true;
    const start = revision.current;
    const canPublish = () => active && isCurrent() && revision.current === start;
    // A committed sync refreshes in place so a dirty Settings form stays mounted.
    if (userPreferences?.user_id !== owner) setIsLoading(true);
    async function load(id: string) {
      try {
        let record = await userPreferenceService.getUserPreferences(id);
        if (!record && canPublish()) {
          record = await userPreferenceService.cacheUserPreferences(id, null, canPublish);
        }
        if (record?.user_id === id && canPublish()) setUserPreferences(record);
      } catch (error) {
        if (canPublish()) console.warn("Local preference initialization failed", error);
      } finally {
        if (active && isCurrent()) setIsLoading(false);
      }
    }
    void load(owner);
    return () => { active = false; };
  }, [owner, isAuthLoading, isProfileSet, sessionKey, isCurrent, preferenceRevision]);

  return (
    <UserPreferenceContext.Provider
      value={{ isLoading, updateUserPreferences, userPreferences: user && userPreferences?.user_id === user.id ? userPreferences : null }}
    >
      {children}
    </UserPreferenceContext.Provider>
  );
};
