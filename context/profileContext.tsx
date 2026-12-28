import { useSessionLifetime } from "@/hooks/useSessionLifetime";
import {
  createContext,
  useEffect,
  useRef,
  useState,
  ReactNode,
  useContext,
} from "react";
import { ProfileInterface } from "@/types/interfaces/types";
import { useAuth } from "./authContext";
import type { ProfilePatch } from "@/services/profileSync";
import { profileService } from "@/services/profileService";
import { useSync } from "@/context/SyncContext";

export interface ProfileContextType {
  isLoading: boolean;
  profile: ProfileInterface | null;
  updateProfile: (patch: ProfilePatch) => Promise<ProfileInterface | null>;
}

export const ProfileContext = createContext<ProfileContextType | undefined>(
  undefined,
);

export function useProfile(): ProfileContextType {
  const value = useContext(ProfileContext);
  if (process.env.NODE_ENV !== "production") {
    if (!value) {
      throw new Error("useProfile must be wrapped in a <ProfileProvider />");
    }
  }
  return value!;
}

export const ProfileProvider = ({ children }: { children: ReactNode }) => {
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [record, setRecord] = useState<{ session: number; profile: ProfileInterface }>();
  const { isProfileSet, invalidateProfile, profileRevision } = useSync();
  const { user, sessionKey, isCurrentSession } = useAuth();
  const owner = user?.id;
  const isCurrent = useSessionLifetime();
  const revision = useRef(0);
  const current = (id: string) => isCurrent() && owner === id && isCurrentSession(id, sessionKey);
  const profile = isProfileSet && record?.session === sessionKey && record.profile.id === owner
    ? record.profile : null;

  async function updateProfile(patch: ProfilePatch) {
    if (!owner || !profile || !current(owner)) return null;
    try {
      const saved = await profileService.updateProfile(owner, patch, current);
      if (!current(owner)) return null;
      revision.current++;
      setRecord({ session: sessionKey, profile: saved });
      return saved;
    } catch {
      return null;
    }
  }

  useEffect(() => {
    if (!isProfileSet || !owner) {
      setRecord(undefined);
      setIsLoading(false);
      return;
    }
    let active = true;
    const start = revision.current;
    const canPublish = () => active && isCurrent() && revision.current === start;
    if (!profile) setIsLoading(true);

    // Only the coordinator fetches profiles. Reload the committed row without
    // unmounting an editor or replacing an edit committed after this read began.
    profileService.getProfile(owner, current).then(cached => {
      if (!canPublish()) return;
      if (cached?.id === owner) setRecord({ session: sessionKey, profile: cached });
      else invalidateProfile();
    }).catch(() => {
      if (canPublish() && !profile) invalidateProfile();
    }).finally(() => {
      if (active && isCurrent()) setIsLoading(false);
    });
    return () => { active = false; };
  }, [owner, isProfileSet, sessionKey, isCurrent, profileRevision]);

  return (
    <ProfileContext.Provider value={{ isLoading, profile, updateProfile }}>
      {children}
    </ProfileContext.Provider>
  );
};
